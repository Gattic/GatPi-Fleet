package dev.pidash.android

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MemoriesTest {
    private fun fixture(page: String) = MemoryPage.parse(JSONObject(javaClass.classLoader!!.getResource("memories.json")!!.readText()).getJSONObject(page))

    @Test fun readsTheHostsPageOfWhatATextAndAFilterFind() {
        val page = fixture("find")
        assertEquals(1768489320000, page.savedAt)
        assertNull(page.error)
        assertEquals(listOf(34, 0, 2, 0), listOf(page.total, page.skipped, page.matched, page.offset))
        assertEquals(MEMORY_FACETS.map { it.first }, page.facets.keys.toList())
        assertEquals(listOf(MemoryFacetValue("episodic", 2), MemoryFacetValue("semantic", 2), MemoryFacetValue("procedural", 1), MemoryFacetValue("strategic", 1)), page.facets.getValue("type"))
        assertEquals(listOf("Relay protocol", "Temporary: release freeze"), page.rows.map { it.title })
        val relay = page.rows[0]
        assertEquals("semantic", relay.type)
        assertTrue(relay.content.startsWith("The dashboard talks to a remote host through pi-dash-relay"))
        assertEquals(listOf("architecture", "api", "contract"), relay.tags)
        assertEquals(listOf("src/relay/protocol.ts", "src/relay/main.ts"), relay.paths)
        assertEquals(listOf("RELAY_VERSION"), relay.symbols)
        assertEquals(listOf(57, "verified", "user", false), listOf(relay.recalls, relay.verification, relay.source, relay.speculative))
        assertEquals(0.92, relay.confidence, 0.0)
        assertEquals(1768479780000, relay.recalledAt)
        assertNull("it does not expire", relay.expiresAt)
        assertNull("a list carries no recall score", relay.score)
        assertNull(relay.factors)
        val freeze = page.rows[1]
        assertNull("never recalled is not recalled when it was written", freeze.recalledAt)
        assertEquals(0, freeze.recalls)
        assertEquals(1768922580000, freeze.expiresAt)
    }

    @Test fun readsWhetherTheMemoriesCanBeChanged() {
        val page = fixture("find")
        assertNull("no session stands in the way", page.readOnly)
        assertTrue(page.rows.none { it.clipped })
        val held = JSONObject(javaClass.classLoader!!.getResource("memories.json")!!.readText()).getJSONObject("find")
        held.put("readOnly", "pi-dash would overwrite the change: update its GatPi-Harness and /reload it, or close it")
        held.getJSONArray("rows").getJSONObject(0).put("clipped", true)
        val parsed = MemoryPage.parse(held)
        assertEquals("pi-dash would overwrite the change: update its GatPi-Harness and /reload it, or close it", parsed.readOnly)
        assertEquals(listOf(true, false), parsed.rows.map { it.clipped })
        assertEquals(parsed.readOnly, MemoriesView(Project("p", null, "project", "/project"), page = parsed).readOnly)
        assertNull("unknown until the first answer", MemoriesView(Project("p", null, "project", "/project")).readOnly)
    }

    @Test fun aDraftIsCheckedBeforeItIsSentAndWrittenAsTheHostReadsIt() {
        val relay = fixture("find").rows[0]
        val draft = MemoryDraft.of(relay)
        assertEquals(listOf("semantic", "Relay protocol", "architecture api contract", "verified", 0.92), listOf(draft.type, draft.title, draft.tags, draft.verification, draft.confidence))
        assertEquals(relay.content, draft.content)
        assertNull(draft.problem())
        assertEquals(MemoryDraft("semantic", "", "", "", "verified", 0.9), MemoryDraft())

        assertEquals("Give the memory a title", MemoryDraft(title = "  ", content = "x").problem())
        assertEquals("Give the memory a text", MemoryDraft(title = "x", content = " \n ").problem())
        assertEquals("The title is longer than 200 characters", MemoryDraft(title = "x".repeat(201), content = "x").problem())
        assertNull("blanks around a text are not part of it", MemoryDraft(title = " ${"x".repeat(200)} ", content = "  ${"y".repeat(2000)}\n").problem())
        assertEquals("The text is longer than 2,000 characters", MemoryDraft(title = "x", content = "y".repeat(2001)).problem())
        assertEquals("A memory has at most 20 tags", MemoryDraft(title = "x", content = "y", tags = (1..21).joinToString(" ") { "t$it" }).problem())
        assertNull(MemoryDraft(title = "x", content = "y", tags = (1..20).joinToString(", ") { "t$it" }).problem())
        assertEquals("A tag is one word of at most 200 characters", MemoryDraft(title = "x", content = "y", tags = "t".repeat(201)).problem())

        assertEquals(listOf("api", "relay", "v9"), MemoryDraft(tags = " api,relay  api\nv9, ").tagList)
        assertEquals(emptyList<String>(), MemoryDraft(tags = " , ").tagList)
        val written = MemoryDraft("strategic", " Ship it ", "\nBy Friday. ", "goal, goal", "inferred", 0.5).wire()
        assertTrue(written.toString(), JSONObject("""{"type":"strategic","title":"Ship it","content":"By Friday.","tags":["goal"],"verification":"inferred","confidence":0.5}""").similar(written))
    }

    @Test fun aChangeNamesTheMemoryAsThePageListedIt() {
        val relay = fixture("find").rows[0]
        assertEquals("add", MemoryChange.Add(MemoryDraft(title = "x", content = "y")).wire().getString("kind"))
        val update = MemoryChange.Update(relay, MemoryDraft.of(relay).copy(content = "Changed.")).wire()
        assertEquals(listOf("update", relay.id, relay.updatedAt, "Changed."), listOf(update.getString("kind"), update.getString("id"), update.getLong("updatedAt"), update.getJSONObject("draft").getString("content")))
        assertTrue(JSONObject("""{"kind":"remove","id":"${relay.id}","updatedAt":${relay.updatedAt}}""").similar(MemoryChange.Remove(relay).wire()))
        assertEquals(listOf("Memory add", "Memory edit", "Memory remove"), listOf(MemoryChange.Add(MemoryDraft()), MemoryChange.Update(relay, MemoryDraft()), MemoryChange.Remove(relay)).map { it.description })

        // The form starts from the memory, or empty; saving a new one adds it, saving another rewrites that one.
        assertEquals(MemoryChange.Add(MemoryDraft()), MemoryEdit().change)
        assertEquals(MemoryDraft.of(relay), MemoryEdit(relay).draft)
        assertEquals(MemoryChange.Update(relay, MemoryDraft.of(relay)), MemoryEdit(relay).change)
    }

    @Test fun readsTheHostsRecallWithEachMemorysScoreAndWhatItWeighed() {
        val page = fixture("recall")
        assertEquals(listOf(34, 14, 12), listOf(page.total, page.matched, page.rows.size))
        assertTrue("a recall has no facets", page.facets.values.all { it.isEmpty() })
        assertEquals(listOf("Performance budget", "Relay protocol", "Reasoning runtime architecture"), page.rows.take(3).map { it.title })
        val scores = page.rows.map { it.score!! }
        assertEquals("best first", scores.sortedDescending(), scores)
        assertEquals(0.7438694979302543, scores[0], 0.0)
        val factors = page.rows[0].factors!!
        assertEquals(0.25, factors.symbolic, 0.0)
        assertEquals(0.9, factors.confidence, 0.0)
        assertEquals(1.0, factors.verification, 0.0)
        assertEquals(1.0, factors.speculativePenalty, 0.0)
        assertTrue(factors.semantic > 0 && factors.recency > 0 && factors.accessRecency > factors.recency)
        // The page model: a recall is whole, a list has more while the host matched more than it sent.
        val project = Project("p", null, "project", "/project")
        assertEquals(0, MemoriesView(project, MemoryQuery(text = "x", recall = RecallScope.Turn), page, page.rows).remaining)
        val list = fixture("find").copy(matched = 120)
        assertEquals(118, MemoriesView(project, MemoryQuery(), list, list.rows).remaining)
        // The next page starts after the last answer, however many of its rows were new to the list.
        val second = list.copy(offset = 50)
        assertEquals(listOf(52, 68), MemoriesView(project, MemoryQuery(), second, list.rows).let { listOf(it.nextOffset, it.remaining) })
        assertEquals(listOf(0, 0), MemoriesView(project).let { listOf(it.nextOffset, it.remaining) })

        // Another question of the same kind keeps the rows in view until its answer arrives; a list is never shown as a recall.
        val listed = MemoriesView(project, MemoryQuery(), list, list.rows)
        assertEquals(list.rows, listed.asking(MemoryQuery(text = "relay", sort = MemorySort.Used)).rows)
        val recalling = listed.asking(MemoryQuery(text = "relay", recall = RecallScope.Turn))
        assertEquals(listOf(null, emptyList<Memory>()), listOf(recalling.page, recalling.rows))
        val recalled = MemoriesView(project, MemoryQuery(text = "x", recall = RecallScope.Turn), page, page.rows)
        assertEquals(page.rows, recalled.asking(MemoryQuery(text = "x", recall = RecallScope.Command)).rows)
        assertTrue(recalled.asking(MemoryQuery(text = "x")).rows.isEmpty())
    }

    @Test fun asksTheGatewayForAPageOfAListOrForARecall() {
        val find = MemoryQuery(text = "  relay version ", filters = mapOf("type" to "semantic", "tag" to "api"), sort = MemorySort.Used).request(50)
        assertEquals(setOf("mode", "text", "filters", "sort", "offset", "limit"), find.keys().asSequence().toSet())
        assertEquals(listOf("find", "relay version", "used", 50, MEMORY_PAGE_SIZE), listOf(find.getString("mode"), find.getString("text"), find.getString("sort"), find.getInt("offset"), find.getInt("limit")))
        assertEquals(mapOf("type" to "semantic", "tag" to "api"), find.getJSONObject("filters").let { f -> f.keys().asSequence().associateWith(f::getString) })
        val everything = MemoryQuery().request(0)
        assertEquals("", everything.getString("text"))
        assertEquals(0, everything.getJSONObject("filters").length())
        assertEquals("newest", everything.getString("sort"))

        // A recall carries the prompt and whose recall it is: the list's filters and order do not apply to it.
        val recall = MemoryQuery(text = " why did it fail ", filters = mapOf("type" to "semantic"), sort = MemorySort.Title, recall = RecallScope.Command).request(0)
        assertEquals(setOf("mode", "text", "scope"), recall.keys().asSequence().toSet())
        assertEquals(listOf("recall", "why did it fail", "command"), listOf(recall.getString("mode"), recall.getString("text"), recall.getString("scope")))
        assertEquals("turn", MemoryQuery(text = "x", recall = RecallScope.Turn).request(0).getString("scope"))
        assertTrue(MemoryQuery().answerable)
        assertFalse("a recall needs a prompt", MemoryQuery(text = "  ", recall = RecallScope.Turn).answerable)
        assertEquals(listOf("newest", "oldest", "recalled", "used", "confidence", "title"), MemorySort.entries.map { it.wire })
    }
}
