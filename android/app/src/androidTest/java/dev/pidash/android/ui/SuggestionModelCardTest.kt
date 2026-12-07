package dev.pidash.android.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import dev.pidash.android.SuggestionModelView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** The card alone: no view model, host commands or app vault. */
class SuggestionModelCardTest {
    @get:Rule val compose = createComposeRule()
    private val haiku = "anthropic/claude-haiku"
    private val flash = "sparky0/DeepSeek-V4.1-Flash"
    private val models = listOf(haiku, flash)
    private val selected = mutableListOf<String>()
    private var retries = 0

    private fun show(view: SuggestionModelView?, enabled: Boolean = true) = compose.setContent {
        MaterialTheme { SuggestionModelCard("session", view, models, enabled, onRetry = { retries++ }, onSelect = { selected += it }) }
    }

    @Test fun nothingCanBeChosenUntilTheSessionSaysWhichModelItUses() {
        show(SuggestionModelView("session"))
        compose.onNodeWithText("Asking the session which model it uses…").assertIsDisplayed()
        compose.onNodeWithText("Search models").assertDoesNotExist()
    }

    @Test fun choosingAModelSendsOnlyThatChoice() {
        show(SuggestionModelView("session", answered = true, model = haiku, loading = false))
        compose.onNodeWithText("Current: $haiku").assertIsDisplayed()
        compose.onNodeWithText("Search models").performClick().performTextInput("flash")
        compose.runOnIdle { assertTrue(selected.isEmpty()) }
        compose.onNodeWithText(flash).performClick()
        compose.runOnIdle { assertEquals(listOf(flash), selected) }
    }

    @Test fun noConfiguredModelIsShownAsNoneSelected() {
        show(SuggestionModelView("session", answered = true, model = null, loading = false))
        compose.onNodeWithText("Current: not selected").assertIsDisplayed()
    }

    @Test fun askingAgainKeepsTheAnswerButHoldsTheChoice() {
        val view = mutableStateOf(SuggestionModelView("session", answered = true, model = haiku, loading = false))
        compose.setContent { MaterialTheme { SuggestionModelCard("session", view.value, models, true, onRetry = {}, onSelect = { selected += it }) } }
        compose.runOnUiThread { view.value = view.value.copy(loading = true) }
        compose.onNodeWithText("Current: $haiku").assertIsDisplayed()
        compose.onNodeWithText("Search models").assertIsNotEnabled()
    }

    @Test fun aSessionThatCannotSayOffersToAskAgainInsteadOfAChoice() {
        show(SuggestionModelView("session", loading = false, error = "prompt suggestion model unavailable; update GatPi-Harness and reload this session"))
        compose.onNodeWithText("prompt suggestion model unavailable; update GatPi-Harness and reload this session").assertIsDisplayed()
        compose.onNodeWithText("Search models").assertDoesNotExist()
        compose.onNodeWithText("Try again").performClick()
        compose.runOnIdle { assertEquals(1, retries) }
    }
}
