package dev.pidash.android.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import dev.pidash.android.SessionTree
import dev.pidash.android.TreeEntry
import dev.pidash.android.TreeFilter
import dev.pidash.android.TreeRow
import dev.pidash.android.TreeView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** The tree sheet with synthetic data only: no pairing, host requests, provider calls or commands. */
class TreeSheetTest {
    @get:Rule val compose = createComposeRule()

    private val rows = listOf(
        TreeRow("u1", null, "user", "Fix the relay test", null, true),
        TreeRow("t1", "u1", "tool", "bash: npm test", null, true),
        TreeRow("a2", "t1", "assistant", "The clock is read twice.", null, true),
        // Only the path to where the session is (a2) is active, as the bridge lists it.
        TreeRow("s1", "a2", "summary", "Tried one reading of the clock.", null, false),
        TreeRow("u2", "a2", "user", "Use one reading", "checkpoint", false),
        TreeRow("a3", "u2", "assistant", "Done: one reading.", null, false),
    )
    private val tree = SessionTree("a2", rows.size, rows)
    private val view = TreeView("s", TreeFilter.Default, tree)

    private fun show(view: TreeView = this.view, canMove: Boolean = true, canLabel: Boolean = true, opened: MutableList<String> = mutableListOf(),
                     filters: MutableList<TreeFilter> = mutableListOf(), actions: MutableList<String> = mutableListOf()) {
        compose.setContent {
            PiDashTheme {
                Column(Modifier) {
                    TreeSheetContent(
                        view, canMove, canLabel,
                        onClose = { actions += "close" }, onFilter = { filters += it }, onRefresh = { actions += "refresh" },
                        onOpen = { opened += it.id }, onBack = { actions += "back" },
                        onGo = { summarize, instructions -> actions += "go:$summarize:$instructions" }, onLabel = { actions += "label:$it" },
                    )
                }
            }
        }
    }

    @Test fun listsTheTreeAsPiDoesAndOpensTheEntryThatIsTapped() {
        val opened = mutableListOf<String>()
        show(opened = opened)
        compose.onNodeWithText("Session tree").assertIsDisplayed()
        compose.onNodeWithText("6 entries under this filter").assertIsDisplayed()
        for (text in listOf("Fix the relay test", "bash: npm test", "The clock is read twice.", "Tried one reading of the clock.", "Use one reading", "Done: one reading.")) {
            compose.onNodeWithText(text).assertIsDisplayed()
        }
        compose.onNodeWithText("label: checkpoint").assertIsDisplayed()
        compose.onNodeWithText("branch summary").assertIsDisplayed()
        compose.onNodeWithText("Use one reading").performClick()
        compose.runOnIdle { assertEquals(listOf("u2"), opened) }
    }

    @Test fun filterChipsAskForAnotherFilterAndSearchNarrowsTheRows() {
        val filters = mutableListOf<TreeFilter>()
        show(filters = filters)
        compose.onNodeWithText("Prompts").performClick()
        compose.runOnIdle { assertEquals(listOf(TreeFilter.UserOnly), filters) }
        compose.onNodeWithTag("tree-search").performTextInput("clock")
        compose.onNodeWithText("The clock is read twice.").assertIsDisplayed()
        compose.onNodeWithText("Tried one reading of the clock.").assertIsDisplayed()
        compose.onNodeWithText("Fix the relay test").assertDoesNotExist()
        compose.onNodeWithTag("tree-search").performTextClearance()
        compose.onNodeWithText("Fix the relay test").assertIsDisplayed()
        compose.onNodeWithText("Use one reading").assertIsDisplayed()
    }

    @Test fun aFoldedRowPutsAwayWhatFollowsIt() {
        show()
        // Only a root, or a branch point whose parent branches too, can be folded: the root here, and the branch it goes on to.
        compose.onNodeWithTag("tree-fold:t1").assertDoesNotExist()
        compose.onNodeWithTag("tree-fold:a2").assertDoesNotExist()
        compose.onNodeWithTag("tree-fold:s1").assertDoesNotExist()
        compose.onNodeWithTag("tree-fold:u1").performClick()
        compose.onNodeWithText("Fix the relay test").assertIsDisplayed()
        compose.onNodeWithText("bash: npm test").assertDoesNotExist()
        compose.onNodeWithText("Use one reading").assertDoesNotExist()
        compose.onNodeWithTag("tree-fold:u1").performClick()
        compose.onNodeWithText("bash: npm test").assertIsDisplayed()
        compose.onNodeWithTag("tree-fold:u2").performClick()
        compose.onNodeWithText("Use one reading").assertIsDisplayed()
        compose.onNodeWithText("Done: one reading.").assertDoesNotExist()
    }

    @Test fun entryPageShowsItsTextAndAsksToGoThereWithAnOptionalSummary() {
        val actions = mutableListOf<String>()
        show(view.copy(entry = rows[4], text = TreeEntry("Use one reading\nof the clock 界", false)), actions = actions)
        compose.onNodeWithText("Use one reading\nof the clock 界").assertIsDisplayed()
        compose.onNodeWithText("on another branch").assertIsDisplayed()
        compose.onNodeWithText("Going here puts the session before this prompt", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Go here").assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(listOf("go:false:"), actions) }
        compose.onNodeWithText("Summarize first").performClick()
        compose.onNodeWithTag("tree-instructions").performTextInput("Keep the fix")
        compose.onNodeWithText("Go here, summarizing the branch left").performClick()
        compose.runOnIdle { assertEquals(listOf("go:false:", "go:true:Keep the fix"), actions) }
    }

    @Test fun entryPageLabelsTheEntryAndRemovesALabelWithAnEmptyOne() {
        val actions = mutableListOf<String>()
        show(view.copy(entry = rows[4], text = TreeEntry("Use one reading", false)), actions = actions)
        compose.onNodeWithText("Save label").assertIsNotEnabled()
        compose.onNodeWithTag("tree-label").performTextReplacement("checkpoint tried")
        compose.onNodeWithText("Save label").assertIsEnabled().performClick()
        compose.onNodeWithText("Remove label").performClick()
        compose.runOnIdle { assertEquals(listOf("label:checkpoint tried", "label:"), actions) }
    }

    @Test fun whereTheSessionAlreadyIsCannotBeGoneToAgain() {
        show(view.copy(entry = rows[2], text = TreeEntry("The clock is read twice.", false)))
        compose.onNodeWithText("The session is already here.").assertIsDisplayed()
        compose.onNodeWithText("on the session's branch").assertIsDisplayed()
        compose.onNodeWithText("Go here").assertIsNotEnabled()
        compose.onNodeWithText("Summarize first").assertIsNotEnabled()
    }

    @Test fun offlineOrBusySessionCanBeLookedAtButNotMoved() {
        show(view.copy(entry = rows[4], text = TreeEntry("Use one reading", false)), canMove = false, canLabel = false)
        compose.onNodeWithText("Go here").assertIsNotEnabled()
        compose.onNodeWithText("Summarize first").assertIsNotEnabled()
        compose.onNodeWithText("Save label").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Back to the tree").assertIsDisplayed()
    }

    @Test fun aBusySessionCanStillLabelAnEntry() {
        // Labelling does not need an idle session, so a busy one keeps that action.
        show(view.copy(entry = rows[4], text = TreeEntry("Use one reading", false)), canMove = false)
        compose.onNodeWithTag("tree-label").performTextInput(" tried")
        compose.onNodeWithText("Save label").assertIsEnabled()
    }

    @Test fun aTreeThatWasNotLoadedSaysSoAndAnErrorIsShown() {
        val loading = mutableStateOf(TreeView("s", TreeFilter.Default, null, loading = true))
        compose.setContent {
            PiDashTheme { Column(Modifier) { TreeSheetContent(loading.value, true, true, {}, {}, {}, {}, {}, { _, _ -> }, {}) } }
        }
        compose.onNodeWithText("Loading the tree…").assertIsDisplayed()
        compose.runOnUiThread { loading.value = TreeView("s", TreeFilter.Default, null, error = "The session tree could not be loaded") }
        compose.onNodeWithText("The session tree could not be loaded").assertIsDisplayed()
        compose.onNodeWithText("The tree was not loaded. Refresh to try again.").assertDoesNotExist()
    }

    @Test fun aClippedEntrySaysItsPromptCannotBePutBack() {
        show(view.copy(entry = rows[4], text = TreeEntry("Use one reading", true)))
        compose.onNodeWithText("cannot be put back in the draft", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Go here").assertIsEnabled()
    }

    @Test fun limitedTreesSayHowManyEntriesTheyHold() {
        val limited = SessionTree("a2", 400, rows)
        show(view.copy(tree = limited))
        compose.onNodeWithText("Showing the newest 6 of 400 entries under this filter").assertIsDisplayed()
        assertTrue(limited.limited)
    }
}
