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
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import androidx.test.platform.app.InstrumentationRegistry
import dev.pidash.android.DashViewModel
import dev.pidash.android.MEMORY_FACETS
import dev.pidash.android.MemoriesView
import dev.pidash.android.Memory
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

    private fun memory(id: String, type: String, title: String, content: String, recalls: Int = 0, score: Double? = null) = Memory(
        id, type, title, content, tags = listOf("architecture"), paths = listOf("src/relay/protocol.ts"), symbols = emptyList(),
        createdAt = now - 7_200_000, updatedAt = now - 3_600_000, recalledAt = (now - 60_000).takeIf { recalls > 0 }, recalls = recalls, confidence = 0.92,
        verification = "verified", source = "user", architectureWeight = 0.93, speculative = false, expiresAt = null, score = score,
        factors = score?.let { RecallFactors(0.31, 0.25, 0.9, 0.99, 0.92, 1.0, 0.5, 0.79, 1.0, 1.0) },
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

    /** The project's id is not one a gateway lists, so a paired device's host is asked about nothing it has. */
    @Test fun aProjectOpensItsMemoriesAndBackReturnsToTheProjects() {
        val vm = DashViewModel(InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application)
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
}
