package dev.pidash.android.ui

import android.app.Application
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.SavedStateHandle
import androidx.test.platform.app.InstrumentationRegistry
import dev.pidash.android.Approval
import dev.pidash.android.DashViewModel
import dev.pidash.android.Dashboard
import dev.pidash.android.Detail
import dev.pidash.android.DraftStorage
import dev.pidash.android.Drafts
import dev.pidash.android.Session
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class SessionApprovalsTest {
    @get:Rule val compose = createComposeRule()
    private val policy = Approval("approval-3f1c9a", "Policy approval required", "bash: rm -rf build\noutside-repo-write: /tmp/report", 1_700_000_000_000, 1_700_000_300_000)
    private val tool = Approval("approval-9a0207", "Allow tool call?", null, 1_700_000_010_000, 1_700_000_310_000)

    @Test fun eachDecisionNamesItsOwnRequest() {
        val decisions = mutableListOf<Pair<String, String>>()
        val approvals = mutableStateOf(listOf(policy, tool))
        val enabled = mutableStateOf(true)
        compose.setContent {
            MaterialTheme { ApprovalsCard(approvals.value, enabled.value) { approval, decision -> decisions += approval.id to decision } }
        }
        compose.onNodeWithText("bash: rm -rf build\noutside-repo-write: /tmp/report").assertIsDisplayed()
        compose.onNodeWithContentDescription("Accept Policy approval required").assertIsEnabled().performClick()
        compose.onNodeWithContentDescription("Deny Allow tool call?").performClick()
        compose.runOnIdle {
            assertEquals(listOf("approval-3f1c9a" to "accept", "approval-9a0207" to "deny"), decisions)
        }
        compose.runOnIdle { enabled.value = false }
        compose.onNodeWithContentDescription("Accept Policy approval required").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Deny Allow tool call?").assertIsNotEnabled()
        compose.runOnIdle { approvals.value = emptyList() }
        compose.onNodeWithText("Approvals").assertDoesNotExist()
    }

    @Test fun aHostThatCannotAnswerYetShowsTheRequestWithoutEnabledDecisions() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val session = Session("s", "r", "project", "/work/project", "working", "bash", null, null, true, null, null, null, null, null, null, null,
            mapOf("approval" to "No approval is pending"))
        val vm = DashViewModel(app, SavedStateHandle(), Drafts(object : DraftStorage {
            override fun read(): String? = null
            override fun save(document: String) = Unit
        }) { session.id })
        compose.setContent {
            MaterialTheme {
                SessionScreen(vm, Dashboard(detail = Detail(session, null, emptyList(), null, null, null, emptyList(), emptyList(), emptyList(), approvals = listOf(policy))), enabled = true)
            }
        }
        compose.onNodeWithText("Policy approval required").performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription("Accept Policy approval required").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Deny Policy approval required").assertIsNotEnabled()
    }
}
