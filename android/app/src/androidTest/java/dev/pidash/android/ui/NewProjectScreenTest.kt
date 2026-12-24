package dev.pidash.android.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import dev.pidash.android.Confirmation
import dev.pidash.android.Directory
import dev.pidash.android.Folder
import dev.pidash.android.HOME_DIRECTORY
import dev.pidash.android.NewProjectView
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

/** The real New project page over folders as the host lists them; what it asks for is recorded instead of sent. */
class NewProjectScreenTest {
    @get:Rule val compose = createComposeRule()
    private val code = Directory("box00", "/home/user/code", "/home/user", listOf(Folder("alpha", "/home/user/code/alpha"), Folder(".cache", "/home/user/code/.cache")), truncated = false)
    private val browsed = mutableListOf<Pair<String?, String>>()
    private val created = mutableListOf<String>()
    private var opened = 0

    private fun show(view: () -> NewProjectView, hosts: List<String> = listOf("box00"), fresh: Boolean = true, canStart: Boolean = true) = compose.setContent {
        MaterialTheme {
            NewProjectContent(view(), hosts, gateway = "192.168.1.20:7443", fresh = fresh, canStart = canStart,
                onBrowse = { host, path -> browsed += host to path }, onOpen = { opened++ }, onCreate = { created += it })
        }
    }

    @Test fun aFolderIsEnteredLeftOrOpenedAndAnotherHostStartsAtItsHome() {
        show({ NewProjectView("box00", code, loading = false) })
        compose.onNodeWithText("/home/user/code").assertIsDisplayed()
        compose.onNodeWithText("box00").assertIsSelected()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(".cache"))
        compose.onNodeWithText("alpha").assertIsDisplayed().performClick()
        compose.onNodeWithText(".cache").performClick()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("Up"))
        compose.onNodeWithText("Up").performClick()
        compose.onNodeWithText("192.168.1.20:7443").performClick()
        assertEquals(listOf<Pair<String?, String>>("box00" to "/home/user/code/alpha", "box00" to "/home/user/code/.cache", "box00" to "/home/user", null to HOME_DIRECTORY), browsed)
        compose.onNodeWithText("Open pi here").performClick()
        assertEquals(1, opened)
    }

    @Test fun trustIsExplicitAndDoesNotCarryOverToAnotherFolder() {
        var confirmation by mutableStateOf(Confirmation("New project", code.location, directory = code, launchEpoch = "first"))
        val choices = mutableListOf<Boolean>()
        compose.setContent {
            MaterialTheme { ConfirmationDialog(confirmation, canConfirm = true, onConfirm = { choices += it }, onCancel = {}) }
        }
        compose.onNodeWithText(code.location).assertIsDisplayed()
        compose.onNodeWithText("Trust this folder").assertIsOff().performClick().assertIsOn()
        compose.onNodeWithText("Trust and start").performClick()
        confirmation = confirmation.copy(description = "box00:/home/user/other", directory = code.copy(path = "/home/user/other"))
        compose.onNodeWithText("Trust this folder").assertIsOff()
        compose.onNodeWithText("Confirm").performClick()
        assertEquals(listOf(true, false), choices)
        confirmation = Confirmation("Close session?", "Close pi")
        compose.onNodeWithText("Trust this folder").assertDoesNotExist()
    }

    @Test fun aNewFolderNeedsANameAndIsAskedForByIt() {
        show({ NewProjectView("box00", code, loading = false) })
        compose.onNodeWithText("Create and open").assertIsNotEnabled()
        compose.onNodeWithText("New folder name").performTextReplacement("   ")
        compose.onNodeWithText("Create and open").assertIsNotEnabled()
        compose.onNodeWithText("New folder name").performTextReplacement("fresh idea")
        compose.onNodeWithText("Create and open").assertIsEnabled().performClick()
        assertEquals(listOf("fresh idea"), created)
        assertEquals(0, opened)
    }

    @Test fun theTopHasNothingAboveItAndALongListingSaysItWasCutShort() {
        show({ NewProjectView(null, Directory(null, "/", null, listOf(Folder("home", "/home")), truncated = true), loading = false) }, hosts = emptyList())
        compose.onNodeWithText("Up").assertIsNotEnabled()
        compose.onNodeWithText("Only the first 1 folders are listed.").assertIsDisplayed()
        // With no remote host there is nothing to choose between.
        compose.onNodeWithText("192.168.1.20:7443").assertDoesNotExist()
    }

    @Test fun aFolderThatCannotBeListedLeavesTheOneShownWithTheReason() {
        var view by mutableStateOf(NewProjectView("box00", code, loading = true))
        show({ view })
        compose.onNodeWithText("Loading folders…").assertIsDisplayed()
        view = view.copy(loading = false, error = "box00: /root cannot be read: permission denied")
        compose.onNodeWithText("box00: /root cannot be read: permission denied").assertIsDisplayed()
        compose.onNodeWithText("Loading folders…").assertDoesNotExist()
        compose.onNodeWithText("/home/user/code").assertIsDisplayed()
        compose.onNodeWithText("alpha").assertIsDisplayed()
    }

    @Test fun nothingStartsWhileAnActionIsPendingAndNothingIsAskedOffline() {
        show({ NewProjectView("box00", code, loading = false) }, fresh = false, canStart = false)
        compose.onNodeWithText("New folder name").performTextReplacement("fresh")
        compose.onNodeWithText("Open pi here").assertIsNotEnabled()
        compose.onNodeWithText("Create and open").assertIsNotEnabled()
        compose.onNodeWithText("Up").assertIsNotEnabled()
        compose.onNodeWithText("box00").assertIsNotEnabled()
        compose.onNodeWithText("alpha").assertIsNotEnabled()
    }
}
