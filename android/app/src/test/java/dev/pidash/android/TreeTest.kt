package dev.pidash.android

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** The tree the host projects for pi's /tree, and how the phone lays it out: indentation, branches, folding and search. */
class TreeTest {
    private fun fixture() = JSONObject(javaClass.classLoader!!.getResource("tree.json")!!.readText())

    private fun row(id: String, parent: String?, text: String = id, kind: String = "user", active: Boolean = true) =
        TreeRow(id, parent, kind, text, null, active)

    private fun wire(vararg rows: Pair<String, String?>) = JSONArray().apply {
        for ((id, parent) in rows) put(JSONObject().put("id", id).put("parent", parent ?: JSONObject.NULL).put("kind", "user").put("text", id).put("active", false))
    }

    @Test fun readsTheTreeTheHostListsForPiSlashTree() {
        val tree = SessionTree.parse(fixture().getJSONObject("tree"))
        assertEquals("a5", tree.leafId)
        assertEquals(14, tree.matched)
        assertEquals(14, tree.rows.size)
        assertFalse(tree.limited)
        assertEquals("a5", tree.position)
        assertEquals(listOf("u1", "t1", "a2", "s1", "u3", "m1", "a4", "b1", "x1", "c1", "a5", "u2", "a3", "l1"), tree.rows.map { it.id })
        val branch = tree.rows.first { it.id == "u2" }
        assertEquals("checkpoint", branch.label)
        assertFalse(branch.active)
        assertEquals("summary", tree.rows.first { it.id == "s1" }.kind)
        // Going to a prompt, or to a message the user wrote, puts its text back in the draft.
        assertTrue(tree.rows.first { it.id == "u1" }.restoresPrompt)
        assertTrue(tree.rows.first { it.id == "x1" }.restoresPrompt)
        assertFalse(tree.rows.first { it.id == "t1" }.restoresPrompt)
        assertEquals("branch summary", tree.rows.first { it.id == "s1" }.role)
    }

    @Test fun indentsAsPiDoesWithOneChildChainsFlatAndBranchPointsDeeper() {
        val tree = SessionTree.parse(fixture().getJSONObject("tree"))
        val lines = treeLines(tree.rows, "", emptySet())
        assertEquals(listOf(0, 0, 0, 1, 2, 2, 2, 2, 2, 2, 2, 1, 2, 2), lines.map { it.depth })
        assertEquals(setOf("s1", "u2"), lines.filter { it.branch }.map { it.row.id }.toSet())
        // Only a root, or a branch point whose parent branches too, can put away what follows it.
        assertEquals(setOf("u1", "s1", "u2"), lines.filter { it.foldable }.map { it.row.id }.toSet())
        assertEquals(11, lines.count { it.row.active })
    }

    @Test fun severalRootsAreListedAtTheMarginWithWhatFollowsThemIndented() {
        val lines = treeLines(listOf(row("r1", null), row("r2", null), row("c1", "r1"), row("c2", "c1")), "", emptySet())
        assertEquals(listOf(0, 0, 1, 1), lines.map { it.depth })
        // A single continuation is not a branch: nothing marks it.
        assertTrue(lines.none { it.branch })
        assertEquals(setOf("r1"), lines.filter { it.foldable }.map { it.row.id }.toSet())
    }

    @Test fun aRowIsListedOnceUnderTheNearestDrawnRowAboveIt() {
        val tree = SessionTree.parse(fixture().getJSONObject("tree"))
        val clock = treeLines(tree.rows, "clock", emptySet())
        assertEquals(listOf("a2", "s1", "u3", "u2"), clock.map { it.row.id })
        // The first hangs under the row above it, at the margin; the rest keep their indentation under drawn rows.
        assertEquals(listOf(0, 1, 2, 1), clock.map { it.depth })
        assertEquals(setOf("s1", "u2"), clock.filter { it.branch }.map { it.row.id }.toSet())
        assertEquals(listOf("u2", "l1"), treeLines(tree.rows, "checkpoint", emptySet()).map { it.row.id })
        assertTrue(treeLines(tree.rows, "nothing here", emptySet()).isEmpty())
        // What the entry is counts as text to find.
        assertEquals(listOf("s1"), treeLines(tree.rows, "summary", emptySet()).map { it.row.id })
    }

    @Test fun foldingPutsAwayEverythingThatFollowsAFoldedRow() {
        val tree = SessionTree.parse(fixture().getJSONObject("tree"))
        val folded = treeLines(tree.rows, "", setOf("u1"))
        assertEquals(listOf("u1"), folded.map { it.row.id })
        assertTrue(folded.single().folded)
        assertTrue(folded.single().foldable)
    }

    @Test fun aTreeThatIsNotATreeIsRefused() {
        // A row whose parent is not listed before it cannot be laid out.
        assertThrows(IllegalArgumentException::class.java) { SessionTree.parse(JSONObject().put("matched", 1).put("rows", wire("b" to "a"))) }
        assertThrows(IllegalArgumentException::class.java) { SessionTree.parse(JSONObject().put("matched", 2).put("rows", wire("a" to null, "a" to null))) }
        assertThrows(IllegalArgumentException::class.java) { SessionTree.parse(JSONObject().put("matched", 0).put("rows", wire("a" to null))) }
    }

    @Test fun theListedRowsSayHowManyEntriesTheFilterMatched() {
        val tree = SessionTree.parse(fixture().getJSONObject("tree").put("matched", 400))
        assertTrue(tree.limited)
        // The session is not at a listed row: the nearest listed row above it is where it is.
        assertEquals("a5", SessionTree.parse(fixture().getJSONObject("tree").put("leafId", "gone")).position)
        assertNull(SessionTree.parse(JSONObject().put("matched", 0).put("rows", JSONArray())).position)
    }

    @Test fun readsOneEntryTextAsFarAsTheHostSendsIt() {
        val entry = TreeEntry.parse(fixture().getJSONObject("entry"))
        assertEquals("Use one reading\nof the clock 界", entry.text)
        assertFalse(entry.clipped)
        assertTrue(TreeEntry.parse(fixture().getJSONObject("entry").put("clipped", true)).clipped)
    }

    @Test fun everyFilterNamesItsWireValue() {
        assertEquals(listOf("default", "no-tools", "user-only", "labeled-only", "all"), TreeFilter.entries.map { it.wire })
        assertEquals(TreeFilter.LabeledOnly, TreeFilter.entries.first { it.label == "Labeled" })
    }
}
