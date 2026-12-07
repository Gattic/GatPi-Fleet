package dev.pidash.android.ui

import android.app.Application
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.SavedStateHandle
import androidx.test.platform.app.InstrumentationRegistry
import dev.pidash.android.DashViewModel
import dev.pidash.android.Dashboard
import dev.pidash.android.Detail
import dev.pidash.android.DraftStorage
import dev.pidash.android.Drafts
import dev.pidash.android.Question
import dev.pidash.android.Session
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class SessionQuestionsTest {
    @get:Rule val compose = createComposeRule()
    private val versioning = Question("question-a", "How should the release be versioned?",
        listOf("1. (Recommended) Bump versionCode to 2", "2. Keep versionCode 1", "3. I will specify the versions"), 1_700_000_000_000)
    private val shrinking = Question("question-b", "Should R8 shrinking be enabled?", listOf("1. Enable it", "2. Leave it off"), 1_700_000_000_004)

    @Test fun questionsAskedTogetherAreAnsweredOneAfterAnother() {
        val answers = mutableListOf<Pair<String, Int?>>()
        val questions = mutableStateOf(listOf(versioning, shrinking))
        val enabled = mutableStateOf(true)
        compose.setContent {
            MaterialTheme { QuestionCard(questions.value, enabled.value) { question, option -> answers += question.id to option } }
        }
        compose.onNodeWithText("How should the release be versioned?").assertIsDisplayed()
        compose.onNodeWithText("1 more after this").assertIsDisplayed()
        compose.onNodeWithTag("question-answer").assertIsNotEnabled()
        compose.onNodeWithText("2. Keep versionCode 1").performClick()
        compose.onNodeWithTag("question-option-1").assertIsSelected()
        compose.onNodeWithTag("question-answer").assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(listOf<Pair<String, Int?>>("question-a" to 1), answers) }

        // The host drops the answered question; the next one starts with nothing chosen.
        compose.runOnIdle { questions.value = listOf(shrinking) }
        compose.onNodeWithText("Should R8 shrinking be enabled?").assertIsDisplayed()
        compose.onNodeWithText("1 more after this").assertDoesNotExist()
        compose.onNodeWithTag("question-answer").assertIsNotEnabled()
        compose.onNodeWithText("Answer in next prompt").performClick()
        compose.runOnIdle { assertEquals(listOf<Pair<String, Int?>>("question-a" to 1, "question-b" to null), answers) }

        compose.runOnIdle { enabled.value = false }
        compose.onNodeWithText("1. Enable it").performClick()
        compose.onNodeWithTag("question-answer").assertIsNotEnabled()
        compose.onNodeWithText("Answer in next prompt").assertIsNotEnabled()
    }

    @Test fun theQuestionTakesThePromptsPlaceUntilItIsAnswered() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val session = Session("s", "r", "project", "/work/project", "needs-you", "needs you", null, null, true, null, null, null, null, null, null, null,
            mapOf("prompt" to null, "question" to null))
        val vm = DashViewModel(app, SavedStateHandle(), Drafts(object : DraftStorage {
            override fun read(): String? = null
            override fun save(document: String) = Unit
        }) { session.id })
        val detail = Detail(session, null, emptyList(), null, null, null, emptyList(), emptyList(), emptyList(), questions = listOf(versioning))
        val state = mutableStateOf(Dashboard(connected = true, detail = detail))
        compose.setContent { MaterialTheme { SessionScreen(vm, state.value, enabled = true) } }
        compose.onNodeWithTag("question-card").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("prompt-field").assertDoesNotExist()
        compose.onNodeWithText("needs you").assertIsDisplayed()

        compose.runOnIdle { state.value = Dashboard(connected = true, detail = detail.copy(questions = emptyList())) }
        compose.onNodeWithTag("question-card").assertDoesNotExist()
        compose.onNodeWithTag("prompt-field").performScrollTo().assertIsDisplayed()
    }
}
