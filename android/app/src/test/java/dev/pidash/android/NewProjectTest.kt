package dev.pidash.android

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The folders of a host as the gateway answers about them, and the hosts a new project can start on. */
class NewProjectTest {
    private fun fixture() = JSONObject(javaClass.classLoader!!.getResource("directories.json")!!.readText())

    @Test fun readsAFolderOfARemoteHostWithThePathEachOfItsFoldersIsAskedBy() {
        val directory = Directory.parse(fixture().getJSONObject("folder"))
        assertEquals(listOf("box00", "/home/user/code", "/home/user", false), listOf(directory.host, directory.path, directory.parent, directory.truncated))
        assertEquals(listOf(Folder("alpha", "/home/user/code/alpha"), Folder("Project Two", "/home/user/code/Project Two"), Folder(".cache", "/home/user/code/.cache")), directory.folders)
        assertEquals("box00:/home/user/code", directory.location)
        assertEquals("code", directory.label)
    }

    @Test fun readsTheTopOfTheGatewaysMachineWhichHasNoParent() {
        val directory = Directory.parse(fixture().getJSONObject("root"))
        assertNull(directory.host)
        assertNull(directory.parent)
        assertEquals(listOf("/", true, "/", "/"), listOf(directory.path, directory.truncated, directory.location, directory.label))
        assertEquals(listOf("/home", "/srv"), directory.folders.map { it.path })
    }

    @Test fun theProjectListNamesEveryHostANewProjectCanStartOn() {
        val listed = """{"projects":[],"unreachable":[{"host":"box01","error":"box01 is offline"}],"hosts":["box00","box01"]}"""
        assertEquals(listOf("box00", "box01"), Projects.parse(JSONObject(listed)).hosts)
        // A gateway that predates new projects names none.
        assertEquals(emptyList<String>(), Projects.parse(JSONObject("""{"projects":[],"unreachable":[]}""")).hosts)
    }
}
