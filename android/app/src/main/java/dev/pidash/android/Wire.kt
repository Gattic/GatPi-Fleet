package dev.pidash.android

import org.json.JSONArray
import org.json.JSONObject

fun JSONObject.text(key: String): String? = if (isNull(key)) null else getString(key)
fun JSONObject.number(key: String): Double? = if (isNull(key)) null else getDouble(key)
fun JSONObject.long(key: String): Long? = if (isNull(key)) null else getLong(key)
fun JSONArray.objects(): List<JSONObject> = (0 until length()).map(::getJSONObject)

data class Plan(val title: String, val complete: Int, val total: Int, val active: String)
/** Work a running session started in the background, with what it was asked to run. */
data class Background(val kind: String, val label: String, val detail: String?, val startedAt: Long, val cpu: Double, val memory: Double) {
    companion object {
        fun parse(j: JSONObject) = Background(j.getString("kind"), j.getString("label"), j.text("detail"),
            j.getLong("startedAt"), j.getDouble("cpu"), j.getDouble("memory"))
    }
}
data class Metrics(val cpu: Double, val memory: Double, val gpuMemory: Double?, val background: List<Background>)
/** A slash command a prompt can run; [name] has no leading slash. */
data class SlashCommand(val name: String, val description: String?, val argumentHint: String?, val source: String)
data class Session(
    val id: String, val revision: String, val label: String, val project: String,
    val status: String, val statusLabel: String, val since: Long?, val attentionKey: String?,
    val connected: Boolean, val model: String?, val thinking: String?, val contextPercent: Double?,
    val plan: Plan?, val metrics: Metrics?, val tokens: Double?, val cost: Double?,
    val commands: Map<String, String?>,
    /** Built-ins pi-dash can run, then Pi's extension commands, prompt templates and skills. */
    val slashCommands: List<SlashCommand> = emptyList(),
) {
    /** A run is in progress, so a prompt must be delivered as a steer or follow-up. */
    val running: Boolean get() = status in listOf("working", "stalled", "rate-limited")

    companion object {
        fun parse(j: JSONObject): Session {
            val status = j.getJSONObject("status")
            val p = j.optJSONObject("plan")
            val r = j.optJSONObject("resources")
            val u = j.optJSONObject("usage")
            val commands = j.getJSONObject("commands")
            return Session(j.getString("id"), j.getString("revision"), j.getString("label"), j.text("project") ?: "Unknown project",
                status.getString("kind"), status.getString("label"), status.number("since")?.toLong(), j.text("attentionKey"),
                j.getBoolean("connected"), j.text("model"), j.text("thinking"), j.number("contextPercent"),
                p?.let { Plan(it.getString("title"), it.getInt("complete"), it.getInt("total"), it.text("active") ?: "") },
                r?.let {
                    Metrics(it.getDouble("cpu"), it.getDouble("memory"), it.number("gpuMemory"),
                        it.optJSONArray("background")?.objects()?.map(Background::parse) ?: emptyList())
                }, u?.number("tokens"), u?.number("cost"),
                commands.keys().asSequence().associateWith { commands.text(it) },
                j.optJSONArray("slashCommands")?.objects()?.map {
                    SlashCommand(it.getString("name"), it.text("description"), it.text("argumentHint"), it.getString("source"))
                } ?: emptyList())
        }
    }
}
data class Ask(val id: Int, val question: String, val answer: String, val status: String, val error: String?, val cost: Double?)
/** A decision the session waits on; [expiresAt] is when the host stops waiting for a remote answer. */
data class Approval(val id: String, val title: String, val detail: String?, val since: Long, val expiresAt: Long) {
    companion object {
        fun parse(j: JSONObject) = Approval(j.getString("id"), j.getString("title"), j.text("detail"), j.getLong("since"), j.getLong("expiresAt"))
    }
}
/** A multiple-choice question the session waits on the person to answer; [text] is Markdown, and an answer names an option by its index. */
data class Question(val id: String, val text: String, val options: List<String>, val since: Long) {
    companion object {
        fun parse(j: JSONObject) = Question(j.getString("id"), j.getString("text"),
            j.getJSONArray("options").let { a -> (0 until a.length()).map(a::getString) }, j.getLong("since"))
    }
}
/** One tool run from the selected session's recent tools; [arguments] and [result] are bounded by the host. */
data class Tool(
    val name: String, val detail: String, val arguments: String?, val result: String?,
    val startedAt: Long, val endedAt: Long?, val isError: Boolean,
) {
    val running: Boolean get() = endedAt == null
    val failed: Boolean get() = isError
    /** Wall-clock run time in milliseconds; unknown while the tool runs. */
    val duration: Long? get() = endedAt?.let { (it - startedAt).coerceAtLeast(0) }
}
/** [prompts] are the session's earlier prompts to recall, oldest first. [allModels] is the host's full catalogue when the session is scoped to fewer models. */
data class Detail(val session: Session, val prompt: String?, val prompts: List<String>, val reply: String?, val suggestion: String?, val error: String?, val models: List<String>, val asks: List<Ask>, val tools: List<Tool>, val roadmap: Roadmap? = null, val context: SessionContext? = null, val allModels: List<String> = emptyList(), val approvals: List<Approval> = emptyList(), val questions: List<Question> = emptyList()) {
    companion object {
        fun parse(j: JSONObject) = Detail(Session.parse(j), j.text("lastPrompt"), j.getJSONArray("prompts").let { a -> (0 until a.length()).map(a::getString) },
            j.text("lastSaid"), j.text("suggestion"), j.text("error"),
            j.getJSONArray("models").let { a -> (0 until a.length()).map(a::getString) },
            j.getJSONArray("asks").objects().map { Ask(it.getInt("id"), it.getString("question"), it.getString("answer"), it.getString("status"), it.text("error"), it.number("cost")) },
            j.getJSONArray("tools").objects().map {
                Tool(it.getString("name"), it.getString("detail"), it.text("arguments"), it.text("result"),
                    it.getLong("startedAt"), it.long("endedAt"), it.getBoolean("isError"))
            },
            j.optJSONObject("roadmap")?.let(Roadmap::parse),
            j.optJSONObject("context")?.let(SessionContext::parse),
            // A host that predates the field offers no models beyond the session's own list.
            j.optJSONArray("allModels")?.let { a -> (0 until a.length()).map(a::getString) } ?: emptyList(),
            // Additive: a host without approvals simply has none pending.
            j.optJSONArray("approvals")?.objects()?.map(Approval::parse) ?: emptyList(),
            // Additive: a host without questions simply has none pending.
            j.optJSONArray("questions")?.objects()?.map(Question::parse) ?: emptyList())
    }
}
/** [host] is a remote host of the gateway's pi-dash, or null for the gateway's own machine. */
data class Project(val id: String, val host: String?, val label: String, val path: String) {
    /** The directory as pi-dash shows it: `host:/path` on a remote host. */
    val location: String get() = host?.let { "$it:$path" } ?: path
}
data class Unreachable(val host: String, val error: String)
/**
 * New/resume choices: the projects of every host that answered, and the hosts that did not. [hosts] names every remote
 * host of the gateway, also one without a project yet: a new project can start on any of them.
 */
data class Projects(val projects: List<Project>, val unreachable: List<Unreachable>, val hosts: List<String> = emptyList()) {
    companion object {
        fun parse(j: JSONObject) = Projects(
            j.getJSONArray("projects").objects().map { Project(it.getString("id"), it.text("host"), it.getString("label"), it.getString("path")) },
            j.getJSONArray("unreachable").objects().map { Unreachable(it.getString("host"), it.getString("error")) },
            // A gateway that predates new projects names no hosts.
            j.optJSONArray("hosts")?.let { a -> (0 until a.length()).map(a::getString) } ?: emptyList(),
        )
    }
}
data class History(val id: String, val title: String, val blocked: String?)

/** What usage is measured in: pi's API-equivalent cost, or tokens (the only measure for models without a price). */
enum class Metric { Cost, Tokens }
/** A session's ([open] while it runs) or a model's usage in one measure. */
data class UsageItem(val label: String, val value: Double, val open: Boolean = false)
/** One machine's usage in one measure; [host] is null for the gateway's own machine, else a remote host's name. */
data class HostUsage(val host: String?, val value: Double)
/** Usage in one measure over a range: per chart bucket (oldest first), the largest sessions and models, and each machine's share. */
data class UsageMeasure(val series: List<Double>, val sessions: List<UsageItem>, val models: List<UsageItem>, val hosts: List<HostUsage>) {
    companion object {
        fun parse(j: JSONObject) = UsageMeasure(
            j.getJSONArray("series").let { a -> (0 until a.length()).map(a::getDouble) },
            j.getJSONArray("sessions").objects().map { UsageItem(it.getString("label"), it.getDouble("value"), it.getBoolean("open")) },
            j.getJSONArray("models").objects().map { UsageItem(it.getString("name"), it.getDouble("value")) },
            j.getJSONArray("hosts").objects().map { HostUsage(it.text("host"), it.getDouble("value")) },
        )
    }
}
/** [range] is "today", "7d" or "30d"; [cacheHit] is the part of prompt tokens read from the provider's cache. */
data class UsageRange(val range: String, val bucketHours: Int, val cost: Double, val tokens: Double, val cacheHit: Double, val costs: UsageMeasure, val tokenCounts: UsageMeasure) {
    fun total(metric: Metric): Double = if (metric == Metric.Cost) cost else tokens
    fun measure(metric: Metric): UsageMeasure = if (metric == Metric.Cost) costs else tokenCounts
    companion object {
        fun parse(j: JSONObject): UsageRange {
            val total = j.getJSONObject("total")
            return UsageRange(j.getString("range"), j.getInt("bucketHours"), total.getDouble("cost"), total.getDouble("tokens"), total.getDouble("cacheHit"),
                UsageMeasure.parse(j.getJSONObject("cost")), UsageMeasure.parse(j.getJSONObject("tokens")))
        }
    }
}
/** Provider-reported subscription windows, separate from local account cooldowns. */
data class QuotaWindow(val label: String, val usedPercent: Double, val resetAt: Long?)
data class QuotaAccount(val provider: String, val status: String, val fetchedAt: Long?, val freshUntil: Long?, val message: String?, val windows: List<QuotaWindow>) {
    fun fresh(now: Long): Boolean = status == "fresh" && freshUntil != null && now < freshUntil
    companion object {
        fun parse(j: JSONObject): QuotaAccount {
            val status = j.getString("status")
            require(status in listOf("fresh", "stale", "unknown", "unsupported")) { "Unsupported quota status" }
            val fetchedAt = if (j.isNull("fetchedAt")) null else j.getLong("fetchedAt")
            val freshUntil = if (j.isNull("freshUntil")) null else j.getLong("freshUntil")
            val windows = j.getJSONArray("windows").objects().map {
                val used = it.getDouble("usedPercent")
                val reset = if (it.isNull("resetAt")) null else it.getLong("resetAt")
                require(used.isFinite() && used in 0.0..100.0 && (reset == null || reset > 0)) { "Invalid quota window" }
                QuotaWindow(it.getString("label"), used, reset)
            }
            if (status == "fresh" || status == "stale") require(fetchedAt != null && freshUntil != null && windows.isNotEmpty()) { "Missing quota reading" }
            return QuotaAccount(j.getString("provider"), status, fetchedAt, freshUntil, j.optString("message").takeUnless { j.isNull("message") }, windows)
        }
    }
}
/** A local account cooldown, not a provider quota reset; [until] is host epoch milliseconds. */
data class AccountCooldown(val provider: String, val until: Long)
/** A remote host of the gateway: its link [status] ("online", "connecting" or "offline") and whether its first scan of session files is still running. */
data class RemoteUsageHost(val host: String, val status: String, val indexing: Boolean) {
    /** What keeps its usage incomplete: not linked, or not fully indexed yet; null when complete. */
    val gap: String? get() = when {
        status == "offline" -> "offline"
        status == "connecting" -> "connecting"
        indexing -> "indexing"
        else -> null
    }
    companion object {
        fun parse(j: JSONObject): RemoteUsageHost {
            val status = j.getString("status")
            require(status in listOf("online", "connecting", "offline")) { "Unsupported host status" }
            return RemoteUsageHost(j.getString("host"), status, j.getBoolean("indexing"))
        }
    }
}
/** The host's usage view as of [at], counting [hosts], its remote hosts, beside itself; null cooldowns means unavailable, not an empty list. */
data class UsageReport(val at: Long, val indexing: Boolean, val quota: List<QuotaAccount>?, val cooldowns: List<AccountCooldown>?, val hosts: List<RemoteUsageHost>, val ranges: List<UsageRange>) {
    fun range(id: String): UsageRange = ranges.first { it.range == id }
    companion object {
        val RANGES = listOf("today", "7d", "30d")
        fun parse(j: JSONObject): UsageReport {
            // Both `hosts` fields arrive together; a gateway without them predates remote-host usage. The status line
            // shows this in two lines, so with a large system font it must be short, and the instruction first.
            require(j.has("hosts")) { "Update the host: its usage report is outdated" }
            val ranges = j.getJSONArray("ranges").objects().map(UsageRange::parse)
            require(ranges.map { it.range } == RANGES) { "Unsupported usage ranges" }
            val quota = if (j.isNull("quota")) null else j.getJSONArray("quota").objects().map(QuotaAccount::parse)
            val cooldowns = if (j.isNull("cooldowns")) null else j.getJSONArray("cooldowns").objects().map {
                AccountCooldown(it.getString("provider"), it.getLong("until"))
            }
            val hosts = j.getJSONArray("hosts").objects().map(RemoteUsageHost::parse)
            return UsageReport(j.getLong("at"), j.getBoolean("indexing"), quota, cooldowns, hosts, ranges)
        }
    }
}
data class ContextParts(val system: Double, val tools: Double, val injected: Double, val user: Double, val assistant: Double, val toolResults: Double, val summary: Double) {
    val total: Double get() = system + tools + injected + user + assistant + toolResults + summary
    companion object {
        fun parse(j: JSONObject): ContextParts {
            val parts = ContextParts(j.getDouble("system"), j.getDouble("tools"), j.getDouble("injected"), j.getDouble("user"),
                j.getDouble("assistant"), j.getDouble("toolResults"), j.getDouble("summary"))
            require(listOf(parts.system, parts.tools, parts.injected, parts.user, parts.assistant, parts.toolResults, parts.summary).all { it >= 0 })
                { "Context parts are estimates and cannot be negative" }
            return parts
        }
    }
}
data class ContextCounts(val user: Int, val assistant: Int, val toolResults: Int, val injected: Int, val imageBlocks: Int) {
    companion object {
        fun parse(j: JSONObject) = ContextCounts(j.getInt("user"), j.getInt("assistant"), j.getInt("toolResults"), j.getInt("injected"), j.getInt("imageBlocks"))
    }
}
/** The host's estimate of what fills the window; [unattributed] is measured context its classifier did not place, null when unknown. */
data class ContextBreakdown(val parts: ContextParts, val unattributed: Double?, val totalBasis: String, val imageTokens: Double, val counts: ContextCounts, val compactAt: Double?, val providerOwned: Boolean) {
    companion object {
        fun parse(j: JSONObject): ContextBreakdown {
            val basis = j.getString("totalBasis")
            require(basis == "measured" || basis == "estimate") { "Unsupported context total basis" }
            return ContextBreakdown(ContextParts.parse(j.getJSONObject("parts")), j.number("unattributed"), basis, j.getDouble("imageTokens"),
                ContextCounts.parse(j.getJSONObject("counts")), j.number("compactAt"), j.optBoolean("providerOwned", false))
        }
    }
}
/** A session's measured context, with [breakdown] absent when the host cannot estimate its composition. */
data class SessionContext(val tokens: Double?, val window: Double?, val percent: Double?, val breakdown: ContextBreakdown?) {
    companion object {
        fun parse(j: JSONObject) = SessionContext(j.number("tokens"), j.number("window"), j.number("percent"),
            j.optJSONObject("breakdown")?.let(ContextBreakdown::parse))
    }
}
/** One session in a context scope; [tokens] null means unknown (or unbridged), never zero. */
data class ContextRow(val id: String?, val label: String, val host: String?, val model: String?, val tokens: Double?, val window: Double?, val percent: Double?, val compactAt: Double?, val live: Boolean, val unbridged: Boolean, val at: Long?, val breakdown: ContextBreakdown?) {
    companion object {
        fun parse(j: JSONObject) = ContextRow(j.text("id"), j.getString("label"), j.text("host"), j.text("model"), j.number("tokens"), j.number("window"),
            j.number("percent"), j.number("compactAt"), j.getBoolean("live"), j.getBoolean("unbridged"), j.long("at"),
            j.optJSONObject("breakdown")?.let(ContextBreakdown::parse))
    }
}
data class ContextHost(val host: String?, val tokens: Double)
data class ContextModel(val model: String, val tokens: Double, val sessions: Int)
/** Totals over a scope: composition covers sessions with a breakdown, fill covers sessions with a known window. */
data class CumulativeContext(val parts: ContextParts, val compositionTokens: Double, val unattributed: Double?, val imageTokens: Double, val imageBlocks: Int, val fillTokens: Double, val fillWindows: Double, val near: Int, val unknown: Int, val unbridged: Int, val endedTokens: Double, val endedSessions: Int, val hosts: List<ContextHost>, val models: List<ContextModel>) {
    companion object {
        fun parse(j: JSONObject) = CumulativeContext(ContextParts.parse(j.getJSONObject("parts")), j.getDouble("compositionTokens"), j.number("unattributed"),
            j.getDouble("imageTokens"), j.getInt("imageBlocks"), j.getDouble("fillTokens"), j.getDouble("fillWindows"), j.getInt("near"),
            j.getInt("unknown"), j.getInt("unbridged"), j.getDouble("endedTokens"), j.getInt("endedSessions"),
            j.getJSONArray("hosts").objects().map { ContextHost(it.text("host"), it.getDouble("tokens")) },
            j.getJSONArray("models").objects().map { ContextModel(it.getString("model"), it.getDouble("tokens"), it.getInt("sessions")) })
    }
}
data class ContextScopeReport(val scope: String, val rows: List<ContextRow>, val cumulative: CumulativeContext) {
    companion object {
        fun parse(j: JSONObject) = ContextScopeReport(j.getString("scope"), j.getJSONArray("rows").objects().map(ContextRow::parse), CumulativeContext.parse(j.getJSONObject("cumulative")))
    }
}
/** The context tab as of [at]: open, today and 30-day scopes with per-session rows and cumulative totals. */
data class ContextReport(val at: Long, val scopes: List<ContextScopeReport>) {
    fun scope(id: String): ContextScopeReport = scopes.first { it.scope == id }
    companion object {
        val SCOPES = listOf("open", "today", "30d")
        fun parse(j: JSONObject): ContextReport {
            val scopes = j.getJSONArray("scopes").objects().map(ContextScopeReport::parse)
            require(scopes.map { it.scope } == SCOPES) { "Unsupported context scopes" }
            return ContextReport(j.getLong("at"), scopes)
        }
    }
}
data class Pending(val id: String, val epoch: String, val description: String)
/** How the action with receipt [id] ended: [accepted] by the host, or refused for [reason]. */
data class Outcome(val id: String, val accepted: Boolean, val reason: String? = null)
data class Dashboard(
    val sessions: List<Session> = emptyList(), val selected: String? = null, val detail: Detail? = null,
    val epoch: String? = null, val seq: Long = 0, val connected: Boolean = false, val fresh: Boolean = false,
    val receivedAt: Long = 0, val updatedAt: Long = 0, val message: String = "Pair with your host to begin",
    /** The retained [detail] predates this connection and must not be presented as live until re-sent. */
    val detailStale: Boolean = false,
)

/** No side effects; sequence gaps or schema mismatches require a new complete snapshot. */
fun reduceFrame(old: Dashboard, frame: JSONObject, now: Long): Dashboard {
    require(frame.getInt("version") == 1) { "Unsupported gateway API; update the app and host together" }
    val epoch = frame.getString("epoch")
    val seq = frame.getLong("seq")
    val type = frame.getString("type")
    if (old.epoch != epoch || !old.connected) require(type == "snapshot" && seq == 1L) { "Expected a fresh snapshot" }
    else require(seq == old.seq + 1) { "Event gap; resynchronising" }
    var state = old.copy(epoch = epoch, seq = seq, connected = true, fresh = true, receivedAt = now, updatedAt = frame.getLong("at"))
    when (type) {
        "snapshot" -> {
            val sessions = frame.getJSONArray("sessions").objects().map(Session::parse)
            val selectedSession = sessions.firstOrNull { it.id == old.selected }
            // Keep the selected session's detail on screen while a reconnect is in flight: the gateway
            // re-sends it, and replacing the page with a loading placeholder meanwhile is jarring.
            // A different gateway epoch or a session that no longer exists drops it (and the selection).
            val detail = old.detail?.takeIf { old.epoch == epoch && it.session.id == selectedSession?.id }
            // The overview omits the prompt's slash commands, so the retained detail keeps the ones its last
            // detail frame sent: a summary-only refresh must not empty the composer's command menu.
            val refreshed = if (selectedSession == null || detail == null) null
                else detail.copy(session = selectedSession.copy(slashCommands = detail.session.slashCommands))
            state = state.copy(sessions = sessions, selected = selectedSession?.id, detail = refreshed,
                detailStale = detail != null && (old.detailStale || !old.connected))
        }
        "detail" -> if (frame.getString("id") == old.selected) state = state.copy(
            detail = frame.optJSONObject("detail")?.let(Detail::parse), detailStale = false)
        "heartbeat", "receipt" -> Unit
        else -> error("Unknown event type")
    }
    return state
}
