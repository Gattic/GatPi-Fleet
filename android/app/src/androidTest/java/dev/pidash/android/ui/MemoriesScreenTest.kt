package dev.pidash.android.ui

import android.app.Application
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import androidx.lifecycle.SavedStateHandle
import androidx.test.platform.app.InstrumentationRegistry
import dev.pidash.android.DashViewModel
import dev.pidash.android.MEMORY_FACETS
import dev.pidash.android.MemoriesView
import dev.pidash.android.Memory
import dev.pidash.android.MemoryDraft
import dev.pidash.android.MemoryEdit
import dev.pidash.android.MemoryFacetValue
import dev.pidash.android.MemoryPage
import dev.pidash.android.MemoryQuery
import dev.pidash.android.MemorySort
import dev.pidash.android.Project
import dev.pidash.android.Projects
import dev.pidash.android.RecallFactors
import dev.pidash.android.RecallScope
import dev.pidash.android.Screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test

/** The real Memories page over pages as the host sends them; the questions it asks are recorded instead of sent. */
class MemoriesScreenTest {
    @get:Rule val compose = createComposeRule()
    private val project = Project("p", "box", "project", "/work/project")
    private val now = 10_000_000L
    private val asked = mutableListOf<Pair<MemoryQuery, Boolean>>()

    private fun memory(id: String, type: String, title: String, content: String, recalls: Int = 0, score: Double? = null, clipped: Boolean = false) = Memory(
        id, type, title, content, tags = listOf("architecture"), paths = listOf("src/relay/protocol.ts"), symbols = emptyList(),
        createdAt = now - 7_200_000, updatedAt = now - 3_600_000, recalledAt = (now - 60_000).takeIf { recalls > 0 }, recalls = recalls, confidence = 0.92,
        verification = "verified", source = "user", architectureWeight = 0.93, speculative = false, expiresAt = null, score = score,
        factors = score?.let { RecallFactors(0.31, 0.25, 0.9, 0.99, 0.92, 1.0, 0.5, 0.79, 1.0, 1.0) }, clipped = clipped,
    )

    private fun page(rows: List<Memory>, matched: Int = rows.size, total: Int = 34) = MemoryPage(
        savedAt = now - 120_000, error = null, total = total, skipped = 0, matched = matched,
        facets = MEMORY_FACETS.associate { (facet, _) -> facet to if (facet == "type") listOf(MemoryFacetValue("episodic", 18), MemoryFacetValue("semantic", 8)) else emptyList() },
        offset = 0, rows = rows,
    )

    /** The page with [initial], taking each question as the view model would, without an answer arriving. */
    private fun show(initial: MemoriesView, fresh: Boolean = true, onMore: () -> Unit = {}, onRefresh: () -> Unit = {}) {
        compose.setContent {
            var view by remember { mutableStateOf(initial) }
            MaterialTheme {
                MemoriesContent(view, fresh, now, onQuery = { query, typing -> asked += query to typing; view = view.asking(query) }, onRefresh = onRefresh, onMore = onMore)
            }
        }
    }

    @Test fun aListIsSearchedFilteredSortedAndReadInFull() {
        val relay = memory("mem_relay", "semantic", "Relay protocol", "A change to the relay messages bumps its version.", recalls = 57)
        val turn = memory("mem_turn", "episodic", "Assistant turn", "Explained the relay.")
        var more = 0
        show(MemoriesView(project, page = page(listOf(relay, turn), matched = 120), rows = listOf(relay, turn)), onMore = { more++ })
        compose.onNodeWithText("34 memories · saved 2m00s ago").assertIsDisplayed()
        compose.onNodeWithText("Relay protocol").assertIsDisplayed()
        compose.onNodeWithText("SEMANTIC").assertIsDisplayed()
        compose.onNodeWithText("57×").assertIsDisplayed()

        // Typing waits for the text to rest; clearing asks at once.
        compose.onNodeWithText("Search memories").performTextReplacement("relay version")
        assertEquals(MemoryQuery(text = "relay version") to true, asked.last())
        compose.onNodeWithContentDescription("Clear memory search").performClick()
        assertEquals(MemoryQuery() to false, asked.last())

        // A facet lists its values with what each would find, and its chip names the one in force.
        compose.onNodeWithText("Type").performClick()
        compose.onNodeWithText("semantic · 8").assertIsDisplayed()
        compose.onNodeWithText("episodic · 18").performClick()
        assertEquals(MemoryQuery(filters = mapOf("type" to "episodic")) to false, asked.last())
        compose.onNodeWithText("Type: episodic").performClick()
        compose.onNodeWithText("Any type").performClick()
        assertEquals(MemoryQuery() to false, asked.last())
        compose.onNodeWithText("Sort: Newest").performClick()
        compose.onNodeWithText("Most recalled").performClick()
        assertEquals(MemoryQuery(sort = MemorySort.Used) to false, asked.last())
        compose.onNodeWithText("Sort: Most recalled").assertIsDisplayed()

        // A tap opens a memory: everything known about it, and its whole text.
        compose.onNodeWithText("Relay protocol").performClick()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("mem_relay"))
        compose.onNodeWithText("mem_relay").assertIsDisplayed()
        compose.onNodeWithText("src/relay/protocol.ts").assertIsDisplayed()
        compose.onNodeWithText("57× · last 1m00s ago", substring = true).assertIsDisplayed()

        // The host matched more than it sent.
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("Show more · 2 of 120 listed"))
        compose.onNodeWithText("Show more · 2 of 120 listed").performClick()
        assertEquals(1, more)
    }

    @Test fun aRecallListsWhatASessionWouldBringBackInItsOrder() {
        val first = memory("mem_budget", "strategic", "Performance budget", "Stay under two percent of a core.", recalls = 41, score = 0.7439)
        val second = memory("mem_relay", "semantic", "Relay protocol", "A change to the relay messages bumps its version.", recalls = 57, score = 0.7151)
        val recall = MemoryQuery(text = "why is a host refused", recall = RecallScope.Turn)
        show(MemoriesView(project, recall, page(listOf(first, second), matched = 14), listOf(first, second)))
        compose.onNodeWithText("2 recalled of the 14 scored · 34 memories · saved 2m00s ago").assertIsDisplayed()
        compose.onNodeWithText("Prompt to recall for").assertIsDisplayed()
        compose.onNodeWithText("Ranked exactly as a pi session ranks", substring = true).assertIsDisplayed()
        compose.onNodeWithText("#1").assertIsDisplayed()
        compose.onNodeWithText("0.744").assertIsDisplayed()
        compose.onNodeWithText("#2").assertIsDisplayed()
        compose.onNodeWithText("Type").assertDoesNotExist()
        compose.onNodeWithText("Show more", substring = true).assertDoesNotExist()
        compose.onNodeWithText("/cognitive-memory").performClick()
        assertEquals(recall.copy(recall = RecallScope.Command) to false, asked.last())
        compose.onNodeWithText("Performance budget").performClick()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("semantic 0.31", substring = true))
        compose.onNodeWithText("semantic 0.31 · symbolic 0.25", substring = true).assertIsDisplayed()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("Find"))
        compose.onNodeWithText("Find").performClick()
        assertNull("the list keeps the text", asked.last().first.recall)
        assertEquals("why is a host refused", asked.last().first.text)
    }

    @Test fun aPageWithNothingToListSaysWhy() {
        show(MemoriesView(project, MemoryQuery(recall = RecallScope.Turn)))
        compose.onNodeWithText("Type a prompt to see which memories a session would recall for it.").assertIsDisplayed()
        compose.onNodeWithContentDescription("Refresh memories").assertIsNotEnabled()
    }

    @Test fun aProjectWithoutMemoriesAnUnreadableOneAndAnOutdatedHostAreNamed() {
        var view by mutableStateOf(MemoriesView(project, loading = true))
        compose.setContent { MaterialTheme { MemoriesContent(view, fresh = true, now, onQuery = { _, _ -> }, onRefresh = {}, onMore = {}) } }
        compose.onNodeWithText("Loading memories…").assertIsDisplayed()
        view = MemoriesView(project, page = MemoryPage(null, null, 0, 0, 0, MEMORY_FACETS.associate { it.first to emptyList() }, 0, emptyList()))
        compose.onNodeWithText("No memories recorded").assertIsDisplayed()
        view = MemoriesView(project, page = MemoryPage(null, "the project's memory file is not valid JSON", 0, 0, 0, MEMORY_FACETS.associate { it.first to emptyList() }, 0, emptyList()))
        compose.onNodeWithText("The memories of this project cannot be shown: the project's memory file is not valid JSON.").assertIsDisplayed()
        view = MemoriesView(project, MemoryQuery(text = "unicorn"), page(emptyList(), matched = 0))
        compose.onNodeWithText("No memory matches. Change the text or the filters.").assertIsDisplayed()
        compose.onNodeWithText("34 memories · 0 match · saved 2m00s ago").assertIsDisplayed()
        view = MemoriesView(project, error = "Update the host: it does not list memories yet")
        compose.onNodeWithText("Update the host: it does not list memories yet").assertIsDisplayed()
        compose.onNodeWithContentDescription("Refresh memories").assertIsEnabled()
    }

    @Test fun aMemoryIsAddedEditedAndRemovedFromThePageUnlessASessionWouldOverwriteIt() {
        val relay = memory("mem_relay", "semantic", "Relay protocol", "A change to the relay messages bumps its version.", recalls = 57)
        val long = memory("mem_long", "episodic", "Long turn", "A text cut short for the phone", clipped = true)
        var view by mutableStateOf(MemoriesView(project, page = page(listOf(relay, long)), rows = listOf(relay, long)))
        var canChange by mutableStateOf(true)
        val asks = mutableListOf<String>()
        compose.setContent {
            MaterialTheme {
                MemoriesContent(
                    view, fresh = true, now, onQuery = { _, _ -> }, onRefresh = {}, onMore = {},
                    canChange = canChange, onAdd = { asks += "add" }, onEdit = { asks += "edit ${it.id}" }, onRemove = { asks += "remove ${it.id}" },
                )
            }
        }
        val list = compose.onNode(hasScrollToIndexAction())
        compose.onNodeWithContentDescription("Add a memory").assertIsEnabled().performClick()
        // A memory's actions come with its details.
        compose.onNodeWithText("Edit").assertDoesNotExist()
        compose.onNodeWithText("Relay protocol").performClick()
        list.performScrollToNode(hasText("Remove"))
        compose.onNodeWithText("Edit").assertIsEnabled().performClick()
        compose.onNodeWithText("Remove").assertIsEnabled().performClick()
        assertEquals(listOf("add", "edit mem_relay", "remove mem_relay"), asks)

        // While another action waits for its receipt, none is offered.
        canChange = false
        compose.onNodeWithContentDescription("Add a memory").assertIsNotEnabled()
        compose.onNodeWithText("Edit").assertIsNotEnabled()
        compose.onNodeWithText("Remove").assertIsNotEnabled()
        canChange = true

        // A session that would save its own copy over a change makes the page read-only, and says which.
        view = view.copy(page = view.page!!.copy(readOnly = "project@box would overwrite the change: update its GatPi-Harness and /reload it, or close it"))
        list.performScrollToNode(hasText("Read-only: project@box would overwrite the change: update its GatPi-Harness and /reload it, or close it."))
        compose.onNodeWithContentDescription("Add a memory").assertIsNotEnabled()
        list.performScrollToNode(hasText("Remove"))
        compose.onNodeWithText("Edit").assertIsNotEnabled()
        compose.onNodeWithText("Remove").assertIsNotEnabled()
        view = view.copy(page = view.page!!.copy(readOnly = null))
        compose.onNodeWithText("Relay protocol").performClick()

        // A memory longer than the phone was sent cannot be rewritten from it, only removed.
        list.performScrollToNode(hasText("Long turn"))
        compose.onNodeWithText("Long turn").performClick()
        list.performScrollToNode(hasText("Part of this memory is longer than the phone shows, so it can be removed but not edited here."))
        list.performScrollToNode(hasText("Remove"))
        compose.onNodeWithText("Edit").assertIsNotEnabled()
        compose.onNodeWithText("Remove").assertIsEnabled().performClick()
        assertEquals("remove mem_long", asks.last())
    }

    @Test fun theFormWritesEveryPartOfAMemoryAndKeepsWhatTheHostRefuses() {
        val relay = memory("mem_relay", "semantic", "Relay protocol", "A change to the relay messages bumps its version.").copy(verification = "contradicted")
        var edit by mutableStateOf(MemoryEdit(relay))
        var saves = 0
        var cancels = 0
        compose.setContent {
            MaterialTheme { MemoryEditDialog(edit, canSave = true, onDraft = { edit = edit.copy(draft = it, error = null) }, onSave = { saves++ }, onCancel = { cancels++ }) }
        }
        compose.onNodeWithText("Edit memory").assertIsDisplayed()
        compose.onNodeWithText("semantic").assertIsSelected()
        // What the memory says of itself stays choosable beside what a person may say.
        compose.onNodeWithText("contradicted").performScrollTo().assertIsSelected()
        compose.onNodeWithText("Confidence 0.92").assertIsDisplayed()

        compose.onNodeWithText("procedural").performScrollTo().performClick()
        compose.onNodeWithText("Relay protocol").performTextReplacement("Relay\nversions")
        compose.onNodeWithText("A change to the relay messages bumps its version.").performTextReplacement("Bump RELAY_VERSION.\nThen update the hosts.")
        compose.onNodeWithText("architecture").performTextReplacement("api, relay")
        compose.onNodeWithText("verified").performScrollTo().performClick()
        assertEquals(MemoryDraft("procedural", "Relay versions", "Bump RELAY_VERSION.\nThen update the hosts.", "api, relay", "verified", 0.92), edit.draft)
        compose.onNodeWithText("42 of 2,000 characters").assertExists()
        compose.onNodeWithText("Save").performClick()
        assertEquals(1, saves)

        // On its way: nothing more can be typed or sent.
        edit = edit.copy(saving = true)
        compose.onNodeWithText("Saving…").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithText("Cancel").assertIsNotEnabled()
        compose.onNodeWithText("Relay versions").assertIsNotEnabled()

        // Refused: the reason, with everything as it was typed.
        edit = edit.copy(saving = false, error = "The same text is already remembered as \"Hosts\" (mem_hosts)")
        compose.onNodeWithText("The same text is already remembered as \"Hosts\" (mem_hosts)").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Relay versions").assertIsEnabled()
        compose.onNodeWithText("Save").assertIsEnabled()
        compose.onNodeWithText("Cancel").performClick()
        assertEquals(1, cancels)
    }

    @Test fun aNewMemoryStartsEmptyAndCannotBeSavedWhileTheHostIsOutOfReach() {
        var edit by mutableStateOf(MemoryEdit())
        compose.setContent { MaterialTheme { MemoryEditDialog(edit, canSave = false, onDraft = { edit = edit.copy(draft = it) }, onSave = {}, onCancel = {}) } }
        compose.onNodeWithText("Add a memory").assertIsDisplayed()
        compose.onNodeWithText("semantic").assertIsSelected()
        compose.onNodeWithText("verified").performScrollTo().assertIsSelected()
        compose.onNodeWithText("Confidence 0.90").assertExists()
        compose.onNodeWithText("0 of 2,000 characters").assertExists()
        compose.onNodeWithText("Save").assertIsNotEnabled()
    }

    /** The project's id is not one a gateway lists, so a paired device's host is asked about nothing it has. */
    @Test fun aProjectOpensItsMemoriesAndBackReturnsToTheProjects() {
        val vm = DashViewModel(InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application, SavedStateHandle())
        vm.projects.value = Projects(listOf(project), emptyList())
        compose.setContent { MaterialTheme { ProjectsScreen(vm, enabled = true) } }
        compose.onNodeWithText("Memories").performClick()
        assertEquals(Screen.Memories, vm.screen.value)
        assertEquals(project, vm.memories.value?.project)
        compose.runOnUiThread { vm.back() }
        assertEquals(Screen.Projects, vm.screen.value)
        assertNull(vm.memories.value)
        assertEquals("the list fetched for this visit is still there", listOf(project), vm.projects.value?.projects)
    }

    /** No gateway is asked: what the phone can tell is wrong is said in the form, and a change that cannot be sent stays in it. */
    @Test fun theFormOfThePageKeepsWhatCannotBeSaved() {
        val vm = DashViewModel(InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application, SavedStateHandle())
        val relay = memory("mem_relay", "semantic", "Relay protocol", "A change to the relay messages bumps its version.")
        compose.runOnUiThread {
            vm.openMemories(project)
            vm.editMemory()
        }
        assertEquals(MemoryEdit(), vm.memoryEdit.value)
        compose.runOnUiThread { vm.saveMemory() }
        assertEquals("Give the memory a title", vm.memoryEdit.value?.error)
        compose.runOnUiThread { vm.memoryDraft(MemoryDraft(title = "Release rule", content = "Tag only from main.")) }
        assertNull("typing clears what was wrong", vm.memoryEdit.value?.error)
        compose.runOnUiThread { vm.saveMemory() }
        compose.waitUntil(5_000) { vm.memoryEdit.value?.saving == false && vm.memoryEdit.value?.error != null }
        assertEquals("Fresh gateway state is required", vm.memoryEdit.value?.error)
        assertEquals("what was typed is still there", "Tag only from main.", vm.memoryEdit.value?.draft?.content)
        compose.runOnUiThread { vm.closeMemoryEdit(); vm.editMemory(relay) }
        assertEquals(MemoryEdit(relay, MemoryDraft.of(relay)), vm.memoryEdit.value)
        // Removing asks first, naming the memory and its project.
        compose.runOnUiThread { vm.confirmRemoveMemory(relay) }
        assertEquals(listOf("Remove memory?", relay), listOf(vm.confirmation.value?.title, vm.confirmation.value?.memory))
        assertEquals("Relay protocol\nbox:/work/project\n\nGatPi-Harness forgets it; it is kept nowhere else.", vm.confirmation.value?.description)
        compose.runOnUiThread { vm.confirmation.value = null; vm.back() }
        assertNull("leaving the page closes its form", vm.memoryEdit.value)
    }
}
