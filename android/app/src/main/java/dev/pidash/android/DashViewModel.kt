package dev.pidash.android

import android.app.Application
import android.os.SystemClock
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import org.json.JSONObject

enum class Screen { Sessions, Session, Jobs, Projects, Memories, NewProject, Usage, Context, Glasses, Pairing }

/** How long typing rests before the memories are asked for again: no faster than the gateway answers one device's questions. */
private const val MEMORY_TYPING_MS = 500L

/** The suggest command; a direction shapes the next suggestion and is never sent as a prompt. */
internal fun suggestionCommand(direction: String): JSONObject {
    val command = JSONObject().put("kind", "suggest")
    val shaped = direction.trim()
    if (shaped.isNotEmpty()) command.put("direction", shaped)
    return command
}

/** Saves [model] ("provider/modelId") as the prompt suggestion model of the session's host; null when it names no provider and id. */
internal fun suggestionModelCommand(model: String): JSONObject? {
    val slash = model.indexOf('/')
    if (slash <= 0 || slash == model.length - 1) return null
    return JSONObject().put("kind", "suggestionModel").put("provider", model.take(slash)).put("id", model.substring(slash + 1))
}

/**
 * The prompt suggestion model session [sessionId] said it uses: [model] once it [answered], null when none is configured.
 * While it is asked again ([loading]) its previous answer stays; [error] says why it could not answer.
 */
data class SuggestionModelView(val sessionId: String, val answered: Boolean = false, val model: String? = null, val loading: Boolean = true, val error: String? = null)

/** The answer to one pending question: an option's index, or an explicit null that leaves the answer to the next prompt. */
internal fun questionCommand(id: String, option: Int?): JSONObject =
    JSONObject().put("kind", "question").put("id", id).put("option", option ?: JSONObject.NULL)

/** The session page has no session to show any more, so the overview is the only honest place to be. */
internal fun sessionPageLostSelection(screen: Screen, state: Dashboard): Boolean =
    screen == Screen.Session && state.connected && state.selected == null

/** [directory] is where a new project starts: in that folder, or with [folder] in a new one of that name made there. */
data class Confirmation(val title: String, val description: String, val target: Session? = null, val command: JSONObject? = null, val project: Project? = null, val history: History? = null, val dismissReceipt: Boolean = false, val git: GitConfirmation? = null, val memory: Memory? = null, val directory: Directory? = null, val folder: String? = null, val launchEpoch: String? = null) {
    val canTrustFolder: Boolean get() = directory != null || (project != null && history == null)
}

/** [drafts] are kept in the app's encrypted vault for the selected session; tests pass their own. */
class DashViewModel @JvmOverloads constructor(
    application: Application,
    private val savedState: SavedStateHandle,
    val drafts: Drafts = (application as DashApp).let { app -> Drafts(VaultDraftStorage(app.vault)) { app.repository.state.value.selected } },
) : AndroidViewModel(application) {
    val app = application as DashApp
    val repository = app.repository
    val screen = MutableStateFlow(Screen.Sessions)
    val filter = MutableStateFlow("")
    val attentionOnly = MutableStateFlow(false)
    val ask = MutableStateFlow("")
    val delivery = MutableStateFlow("followUp")
    val confirmation = MutableStateFlow<Confirmation?>(null)
    /** The project choices fetched for this visit to Projects; null until they arrive. */
    val projects = MutableStateFlow<Projects?>(null)
    val projectFilter = MutableStateFlow("")
    val history = MutableStateFlow<List<History>>(emptyList())
    val project = MutableStateFlow<Project?>(null)
    /** The report and its receipt-time anchor survive Activity recreation together. */
    val usage = MutableStateFlow<UsageSnapshot?>(null)
    val usageRange = MutableStateFlow(UsageReport.RANGES.first())
    val usageMetric = MutableStateFlow(Metric.Cost)
    /** The context report and its selected scope; both survive Activity recreation. */
    val context = MutableStateFlow<ContextReport?>(null)
    val contextScope = MutableStateFlow(ContextReport.SCOPES.first())
    val git = MutableStateFlow<GitView?>(null)
    private var gitVisit = 0
    /** The session tree sheet of the session it was opened for; null while it is closed. */
    val tree = MutableStateFlow<TreeView?>(null)
    private var treeRequest: Job? = null
    private var treeEntryRequest: Job? = null
    /** The prompt suggestion model of the session it was asked of; null until a session's Manage tab asks. */
    val suggestionModel = MutableStateFlow<SuggestionModelView?>(null)
    private var suggestionModelRequest: Job? = null
    /** The Memories page of the project it was opened for; null while it is closed. */
    val memories = MutableStateFlow<MemoriesView?>(null)
    private var memoriesRequest: Job? = null
    /** The memory being written on the Memories page; null while its form is closed. */
    val memoryEdit = MutableStateFlow<MemoryEdit?>(null)
    /** The New project page; null while it is closed. */
    val newProject = MutableStateFlow<NewProjectView?>(null)
    private var directoryRequest: Job? = null
    val busy = MutableStateFlow(false)
    init {
        try { drafts.restore() } catch (_: Exception) { repository.message("Saved drafts unavailable; credentials may need re-pairing") }
        // Come back to the page and session that were open before the process was reclaimed, rather
        // than rebuilding the app on the overview. A session that is gone falls back to Sessions.
        val restored = savedState.get<String>(KEY_SCREEN)?.let { name -> Screen.entries.firstOrNull { it.name == name } } ?: Screen.Sessions
        val selectedId = savedState.get<String>(KEY_SELECTED)
        val paired = repository.host() != null
        when {
            restored == Screen.Session && paired && selectedId != null -> {
                screen.value = Screen.Session
                repository.select(selectedId)
            }
            // The Memories and New project pages are opened from the project list, which is fetched again.
            restored in listOf(Screen.Projects, Screen.Memories, Screen.NewProject) && paired -> openProjects()
            restored == Screen.Usage && paired -> openUsage()
            restored == Screen.Context && paired -> openContext()
            restored in listOf(Screen.Sessions, Screen.Jobs, Screen.Glasses, Screen.Pairing) -> screen.value = restored
            else -> screen.value = Screen.Sessions
        }
        viewModelScope.launch { screen.collect { savedState[KEY_SCREEN] = it.name } }
        viewModelScope.launch {
            repository.state.collect { state ->
                if (savedState.get<String>(KEY_SELECTED) != state.selected) savedState[KEY_SELECTED] = state.selected
                if (sessionPageLostSelection(screen.value, state)) back()
            }
        }
    }
    fun select(session: Session) { closeGit(); closeTree(); repository.select(session.id); drafts.open(); ask.value = ""; screen.value = Screen.Session }
    /** Leaves session detail (or any other screen) for the overview, ending the detail subscription. A project's memories and a new project lead back to the projects. */
    fun back() {
        if (screen.value == Screen.Memories) { closeMemories(); return }
        if (screen.value == Screen.NewProject) { closeNewProject(); return }
        closeGit(); closeTree(); screen.value = Screen.Sessions; repository.select(null)
    }
    fun resetDrafts() { drafts.clear(); ask.value = "" }
    fun run(action: suspend () -> Unit) {
        if (busy.value) return
        viewModelScope.launch {
            busy.value = true
            try { action() } catch (e: Exception) {
                if (e is CancellationException) throw e
                repository.message(e.message ?: "Operation failed")
            } finally { busy.value = false }
        }
    }
    fun prompt(session: Session) {
        val command = JSONObject().put("kind", "prompt").put("text", drafts.text.value)
        if (session.running) command.put("deliverAs", delivery.value)
        drafts.sent()
        run { repository.command(session, command) }
    }
    fun ask(session: Session) { run { repository.command(session, JSONObject().put("kind", "ask").put("question", ask.value)) } }
    /** Answers one pending approval by the id the host published; accept lets the request continue, deny stops it. */
    fun approve(session: Session, id: String, decision: String) { run { repository.command(session, JSONObject().put("kind", "approval").put("id", id).put("decision", decision)) } }
    /** Answers one pending question with the index of the chosen option, or with null to answer it in the next prompt instead. */
    fun answer(session: Session, id: String, option: Int?) { run { repository.command(session, questionCommand(id, option)) } }
    fun suggest(session: Session, direction: String = "") { run { repository.command(session, suggestionCommand(direction)) } }
    /** Asks [session] which model its prompt suggestions use. The latest question wins: an earlier answer still on its way is dropped. */
    fun askSuggestionModel(session: Session) {
        suggestionModelRequest?.cancel()
        val before = suggestionModel.value?.takeIf { it.sessionId == session.id && it.answered }
        suggestionModel.value = before?.copy(loading = true) ?: SuggestionModelView(session.id)
        suggestionModelRequest = viewModelScope.launch {
            suggestionModel.value = try {
                SuggestionModelView(session.id, answered = true, model = repository.suggestionModel(session), loading = false)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                // A gateway that predates the suggestion model knows no such route.
                val outdated = e is GatewayFailure && e.status == 404 && e.message == "Unknown endpoint"
                SuggestionModelView(session.id, loading = false, error = if (outdated) "Update the host: it cannot choose the prompt suggestion model yet" else e.message ?: "The prompt suggestion model could not be read")
            }
        }
    }
    /** Saves [model] for every session on [session]'s host, then asks the session which model it uses now. */
    fun chooseSuggestionModel(session: Session, model: String) {
        val command = suggestionModelCommand(model) ?: return
        run { if (repository.commandOutcome(session, command)?.accepted == true) askSuggestionModel(session) }
    }
    /** Removes an exited session from the list, here and in pi-dash, then returns to the list. */
    fun dismiss(session: Session) { run { repository.command(session, JSONObject().put("kind", "dismiss")); back() } }
    /**
     * Runs a choice from the overview's session menu without leaving the overview. Dismiss acts at once;
     * the other commands open their confirmation, which selects the pressed session when it is confirmed.
     */
    fun listCommand(session: Session, kind: String) {
        if (kind != "dismiss") { confirm(session, kind); return }
        // Commands act on the selected session, so select it before dismissing.
        if (repository.state.value.selected != session.id) repository.select(session.id)
        dismiss(session)
    }
    fun confirm(session: Session, kind: String) {
        val (title, text) = when (kind) {
            "abort" -> "Abort run?" to "Abort the current run? This does not close pi."
            "shutdown" -> "Close session?" to "Close gracefully after the current run and queued messages finish? Abort is a separate action."
            "compact" -> "Compact context?" to "Summarise this session's context now using its model? Only available while idle."
            "reload" -> "Reload session?" to "Reload pi's extensions, skills, prompts, themes and context files without closing pi or clearing the conversation. Only available while idle. Select the reloaded session from Sessions afterward."
            "new" -> "New session?" to "Start a fresh conversation in the same project, like pi's /new or /clear. This clears the current session's context; its saved conversation stays in pi's history. Only available while idle. Select the new session from Sessions afterward."
            "resume" -> "Resume session?" to "Start pi again on the same host and resume this exited session's saved conversation. Select the resumed session from Sessions afterward."
            "restart" -> "Restart session?" to "Close pi gracefully, then resume this same saved conversation in a new pi process on the same host. Only available while idle. Select the restarted session from Sessions afterward."
            else -> error("Unsupported confirmation")
        }
        confirmation.value = Confirmation(title, "${session.label}\n${session.project}\n${session.statusLabel}\n\n$text", session, JSONObject().put("kind", kind))
    }
    fun confirmLaunch(p: Project, h: History?) {
        confirmation.value = Confirmation(if (h == null) "New session" else "Resume session", "${p.location}\n${h?.title ?: "Start a fresh pi session"}",
            project = p, history = h, launchEpoch = repository.state.value.epoch)
    }
    fun confirmed(trustFolder: Boolean = false) {
        val c = confirmation.value ?: return
        confirmation.value = null
        run {
            if (trustFolder) require(c.canTrustFolder && c.launchEpoch != null && c.launchEpoch == repository.state.value.epoch) {
                "Gateway or folder changed; open the folder and confirm again"
            }
            when {
                c.dismissReceipt -> { repository.clearPending(); repository.message("Receipt dismissed after manual inspection; no command was replayed") }
                c.git != null -> { closeGit(); repository.gitAction(c.git) }
                c.memory != null -> memories.value?.let { view ->
                    if (repository.changeMemory(view.project, MemoryChange.Remove(c.memory))?.accepted == true) refreshMemories()
                }
                c.target != null && c.command != null -> {
                    // The command API acts on the selected session; a menu confirmation names its target explicitly.
                    if (repository.state.value.selected != c.target.id) repository.select(c.target.id)
                    repository.command(c.target, c.command)
                    if (c.command.getString("kind") in listOf("reload", "new", "resume", "restart")) back()
                }
                // The new session appears in Sessions. What the host refuses is said in the status line, and the folder stays open.
                c.directory != null -> if (repository.launch(c.directory, c.folder, trustFolder)?.accepted == true) { closeNewProject(); back() }
                c.project != null -> repository.launch(c.project, c.history, trustFolder)
            }
        }
    }
    fun closeGit() { gitVisit++; git.value = null; if (confirmation.value?.git != null) confirmation.value = null }
    fun openGit(session: Session) {
        if (busy.value) return
        closeGit()
        git.value = GitView(session.id)
        gitRead(session) { it.copy(menu = repository.git(session)) }
    }
    private fun gitRead(session: Session, read: suspend (GitView) -> GitView) {
        val visit = gitVisit
        val epoch = repository.state.value.epoch
        run {
            val current = git.value ?: return@run
            val result = try { read(current).copy(error = null) } catch (e: Exception) {
                if (e is CancellationException) throw e
                current.copy(error = e.message ?: "Git operation failed")
            }
            // A late response must not reopen a menu or populate a different session/gateway.
            if (visit == gitVisit && repository.state.value.selected == session.id && repository.state.value.epoch == epoch) git.value = result
        }
    }
    fun gitBranches(session: Session) = gitRead(session) { it.copy(branches = repository.gitBranches(session), status = null) }
    fun gitStatus(session: Session) = gitRead(session) { it.copy(status = repository.gitStatus(session), branches = null) }
    fun confirmGit(session: Session, kind: String, branch: String? = null) {
        val view = git.value?.takeIf { it.sessionId == session.id } ?: return
        val menu = view.menu ?: return
        val action = menu.actions.single { it.kind == kind }
        if (action.blocked != null) { repository.message(action.blocked); return }
        if (kind == "switch" && view.branches?.none { it.name == branch && !it.current } != false) return
        val text = if (kind == "switch") "Switch ${session.label} in ${menu.location} from ${menu.head} to $branch?${menu.warning}" else action.description!!
        confirmation.value = Confirmation("Git · ${action.label}", text, git = GitConfirmation(session, menu, kind, branch))
    }
    /** Puts the review/commit prompt in the draft; returns false when no git menu is open. */
    fun gitCommitPrompt(session: Session): Boolean {
        val menu = git.value?.takeIf { it.sessionId == session.id }?.menu ?: return false
        drafts.edit(menu.commitPrompt)
        delivery.value = if (session.running) "followUp" else "steer"
        closeGit()
        repository.message("Review the draft in Chat, then Send prompt. Nothing has been sent.")
        return true
    }
    /** Opens the tree of [session] as pi's /tree first lists it. */
    fun openTree(session: Session) {
        closeTree()
        tree.value = TreeView(session.id)
        askTree(session)
    }
    fun closeTree() {
        treeRequest?.cancel()
        treeEntryRequest?.cancel()
        tree.value = null
    }
    /** Lists the tree under another of pi's filters. */
    fun treeFilter(session: Session, filter: TreeFilter) {
        val view = tree.value?.takeIf { it.sessionId == session.id && it.filter != filter } ?: return
        // The rows of another filter are not this one's: show none until they arrive.
        tree.value = view.copy(filter = filter, tree = null)
        askTree(session)
    }
    fun refreshTree(session: Session) = askTree(session)
    /** The latest question wins: an answer still on its way to an earlier one is dropped. */
    private fun askTree(session: Session) {
        val view = tree.value?.takeIf { it.sessionId == session.id } ?: return
        treeRequest?.cancel()
        tree.value = view.copy(loading = true, error = null)
        treeRequest = viewModelScope.launch {
            val answer = try { repository.tree(session, view.filter) } catch (e: Exception) {
                if (e is CancellationException) throw e
                // A gateway that predates the tree knows no such route.
                val outdated = e is GatewayFailure && e.status == 404 && e.message == "Unknown endpoint"
                tree.value = tree.value?.copy(loading = false, error = if (outdated) "Update the host: it does not list session trees yet" else e.message ?: "The session tree could not be loaded")
                return@launch
            }
            // The entry being looked at is shown as the tree now lists it (its label may have changed).
            tree.value = tree.value?.let { current -> current.copy(tree = answer, loading = false, entry = current.entry?.let { open -> answer.rows.firstOrNull { it.id == open.id } ?: open }) }
        }
    }
    /** Opens [row] of the tree and asks the host for its whole text. */
    fun openTreeEntry(session: Session, row: TreeRow) {
        val view = tree.value?.takeIf { it.sessionId == session.id } ?: return
        treeEntryRequest?.cancel()
        tree.value = view.copy(entry = row, text = null, textError = null)
        treeEntryRequest = viewModelScope.launch {
            val text = try { repository.treeEntry(session, row.id) } catch (e: Exception) {
                if (e is CancellationException) throw e
                tree.value = tree.value?.copy(textError = e.message ?: "The entry's text could not be loaded")
                return@launch
            }
            tree.value = tree.value?.copy(text = text)
        }
    }
    fun closeTreeEntry() {
        treeEntryRequest?.cancel()
        tree.value = tree.value?.copy(entry = null, text = null, textError = null)
    }
    /**
     * Moves [session] to the open entry of its tree, like choosing it in pi's /tree; with [summarize], pi first
     * summarizes the branch it leaves, following [instructions] when given. Going to a prompt puts its text in the
     * draft, unless a draft is being written, and calls [onPrompt] to show it. Nothing is sent as a prompt.
     */
    fun treeGo(session: Session, summarize: Boolean, instructions: String, onPrompt: () -> Unit) {
        val view = tree.value?.takeIf { it.sessionId == session.id } ?: return
        val row = view.entry ?: return
        val command = JSONObject().put("kind", "tree").put("entryId", row.id).put("summarize", summarize)
        if (summarize && instructions.isNotBlank()) command.put("instructions", instructions.trim())
        run {
            // What the host refuses, or has not answered, is already said in the status line; the tree stays open.
            if (repository.commandOutcome(session, command)?.accepted != true) return@run
            closeTree()
            val moved = if (summarize) "pi is summarizing the branch it leaves, then moves" else "Moved in the session tree"
            val prompt = view.text?.takeIf { row.restoresPrompt && !it.clipped && it.text.isNotBlank() }
            when {
                prompt == null -> repository.message("$moved.")
                drafts.text.value.isNotBlank() -> repository.message("$moved. Your unsent draft was kept; the prompt you went back to is in pi's own editor.")
                else -> {
                    drafts.edit(prompt.text)
                    onPrompt()
                    repository.message("$moved. Edit the prompt in Chat, then Send prompt. Nothing has been sent.")
                }
            }
        }
    }
    /** Labels the open entry of [session]'s tree; an empty [label] removes the label it has. */
    fun treeLabel(session: Session, label: String) {
        val row = tree.value?.takeIf { it.sessionId == session.id }?.entry ?: return
        run {
            val command = JSONObject().put("kind", "label").put("entryId", row.id).put("label", label.trim())
            if (repository.commandOutcome(session, command)?.accepted == true) askTree(session)
        }
    }
    fun openProjects() {
        screen.value = Screen.Projects
        // An earlier visit's list may be in an outdated order, and replacing it when the fetch answers
        // would move rows under the user's finger. Show nothing until this visit's list arrives.
        projects.value = null
        project.value = null
        history.value = emptyList()
        run { projects.value = repository.projects() }
    }
    fun openUsage() {
        screen.value = Screen.Usage
        // An earlier visit's report may be long outdated, or another host's after re-pairing.
        usage.value = null
        refreshUsage()
    }
    fun refreshUsage() { run {
        val report = repository.usage()
        usage.value = UsageSnapshot(report, SystemClock.elapsedRealtime())
    } }
    fun openContext() {
        screen.value = Screen.Context
        // An earlier visit's report may be long outdated, or another host's after re-pairing.
        context.value = null
        refreshContext()
    }
    fun refreshContext() { run { context.value = repository.context() } }
    /** Opens the Memories page of [p] with every memory, newest first. */
    fun openMemories(p: Project) {
        screen.value = Screen.Memories
        memories.value = MemoriesView(p)
        askMemories()
    }
    /** Back to the project list as it was. */
    fun closeMemories() {
        memoriesRequest?.cancel()
        memories.value = null
        memoryEdit.value = null
        screen.value = Screen.Projects
    }
    /** Opens the New project page on the home directory of the gateway's machine. */
    fun openNewProject() {
        screen.value = Screen.NewProject
        newProject.value = NewProjectView()
        browse(null, HOME_DIRECTORY)
    }
    /** Back to the project list as it was. */
    fun closeNewProject() {
        directoryRequest?.cancel()
        newProject.value = null
        if (confirmation.value?.directory != null) confirmation.value = null
        screen.value = Screen.Projects
    }
    /**
     * Lists the folders of [path] on [host]. The latest question wins, and a folder that cannot be listed leaves the
     * one shown in place, with the reason.
     */
    fun browse(host: String?, path: String) {
        val view = newProject.value ?: return
        directoryRequest?.cancel()
        // Another host's folders are not this one's: show none until its own arrive.
        newProject.value = view.copy(host = host, directory = view.directory?.takeIf { it.host == host }, loading = true, error = null)
        directoryRequest = viewModelScope.launch {
            val answer = try { repository.directory(host, path) } catch (e: Exception) {
                if (e is CancellationException) throw e
                // A gateway that predates new projects knows no such route.
                val outdated = e is GatewayFailure && e.status == 404 && e.message == "Unknown endpoint"
                newProject.value = newProject.value?.copy(loading = false, error = if (outdated) "Update the host: it cannot start new projects yet" else e.message ?: "The folders could not be listed")
                return@launch
            }
            newProject.value = newProject.value?.copy(directory = answer, loading = false)
        }
    }
    /** Asks before pi starts in the folder shown, or with [folder] in a new folder of that name made there. */
    fun confirmNewProject(folder: String? = null) {
        val directory = newProject.value?.directory ?: return
        val name = folder?.trim()
        val location = if (name == null) directory.location else "${directory.location.trimEnd('/')}/$name"
        val action = if (name == null) "Start a fresh pi session in this folder." else "Create this folder and start a fresh pi session in it."
        confirmation.value = Confirmation(if (name == null) "New project" else "New project in a new folder", "$location\n\n$action",
            directory = directory, folder = name, launchEpoch = repository.state.value.epoch)
    }
    /** Opens the form for a new memory, or for [memory] to be rewritten. */
    fun editMemory(memory: Memory? = null) { memoryEdit.value = MemoryEdit(memory) }
    fun memoryDraft(draft: MemoryDraft) { memoryEdit.value?.takeIf { !it.saving }?.let { memoryEdit.value = it.copy(draft = draft, error = null) } }
    fun closeMemoryEdit() { memoryEdit.value = null }
    /** Asks the host to keep what the form says. The form closes once it has; what it refuses stays in the form with the reason. */
    fun saveMemory() {
        val view = memories.value ?: return
        val edit = memoryEdit.value?.takeIf { !it.saving } ?: return
        edit.draft.problem()?.let { memoryEdit.value = edit.copy(error = it); return }
        if (busy.value) return
        memoryEdit.value = edit.copy(saving = true, error = null)
        run {
            val outcome = try { repository.changeMemory(view.project, edit.change) } catch (e: Exception) {
                memoryEdit.value = memoryEdit.value?.copy(saving = false, error = e.message ?: "The memory could not be saved")
                if (e is CancellationException) throw e
                return@run
            }
            when {
                outcome?.accepted == true -> { memoryEdit.value = null; refreshMemories() }
                else -> memoryEdit.value = memoryEdit.value?.copy(saving = false, error = outcome?.reason ?: "The host has not said whether it kept this. Check the list before saving again.")
            }
        }
    }
    /** Asks before [memory] is removed: it is kept nowhere else. */
    fun confirmRemoveMemory(memory: Memory) {
        val view = memories.value ?: return
        confirmation.value = Confirmation("Remove memory?", "${memory.title}\n${view.project.location}\n\nGatPi-Harness forgets it; it is kept nowhere else.", memory = memory)
    }
    /** Asks another question about the open project's memories; [typing] waits for the text to rest first. */
    fun memoryQuery(query: MemoryQuery, typing: Boolean = false) {
        val view = memories.value ?: return
        val next = query.copy(text = query.text.take(MEMORY_TEXT_MAX))
        if (next == view.query) return
        memories.value = view.asking(next)
        askMemories(if (typing) MEMORY_TYPING_MS else 0)
    }
    /** Asks the same question again, from its first page. */
    fun refreshMemories() = askMemories()
    /** Asks for the next page of a list. */
    fun moreMemories() { memories.value?.takeIf { !it.loading && it.remaining > 0 }?.let { askMemories(offset = it.nextOffset) } }
    /** The latest question wins: an answer still on its way to an earlier one is dropped. */
    private fun askMemories(delayMs: Long = 0, offset: Int = 0) {
        val view = memories.value ?: return
        memoriesRequest?.cancel()
        if (!view.query.answerable) { memories.value = view.copy(page = null, rows = emptyList(), loading = false, error = null); return }
        memories.value = view.copy(loading = true, error = null)
        memoriesRequest = viewModelScope.launch {
            delay(delayMs)
            val answer = try { repository.memories(view.project, view.query, offset) } catch (e: Exception) {
                if (e is CancellationException) throw e
                // A gateway that predates the page knows no such route.
                val outdated = e is GatewayFailure && e.status == 404 && e.message == "Unknown endpoint"
                memories.value = memories.value?.copy(loading = false, error = if (outdated) "Update the host: it does not list memories yet" else e.message ?: "The memories could not be loaded")
                return@launch
            }
            memories.value = memories.value?.let { current ->
                // A session may have recorded memories since the pages before: one that moved into this page is already listed.
                val listed = current.rows.mapTo(HashSet()) { it.id }
                current.copy(page = answer, rows = if (offset == 0) answer.rows else current.rows + answer.rows.filter { it.id !in listed }, loading = false)
            }
        }
    }
    /** Expands one project's resumable history in place; selecting it again collapses it. */
    fun history(p: Project) {
        if (project.value == p) { project.value = null; return }
        project.value = p
        history.value = emptyList()
        run { history.value = repository.history(p) }
    }

    private companion object {
        const val KEY_SCREEN = "screen"
        const val KEY_SELECTED = "selected"
    }
}
