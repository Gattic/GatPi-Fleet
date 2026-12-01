package dev.pidash.android

import org.json.JSONArray
import org.json.JSONObject

/** Memories asked for at once; the gateway accepts no more. */
const val MEMORY_PAGE_SIZE = 50
/** Characters of a text to find or a prompt to recall for; the gateway accepts no more. */
const val MEMORY_TEXT_MAX = 4000

/** Characters of a memory's title, of its text and of one of its tags, and how many tags it has; the gateway accepts no more. */
const val MEMORY_TITLE_MAX = 200
const val MEMORY_CONTENT_MAX = 2000
const val MEMORY_TAG_MAX = 200
const val MEMORY_TAGS_MAX = 20
/** The kinds of memory GatPi-Harness keeps. */
val MEMORY_TYPES = listOf("episodic", "semantic", "procedural", "strategic")
/** How well founded a person may say a memory is. */
val MEMORY_VERIFICATIONS = listOf("verified", "corroborated", "inferred", "speculative", "stale")

/** The orders a project's memories can be listed in; [wire] is the gateway's name. */
enum class MemorySort(val wire: String, val label: String) {
    Newest("newest", "Newest"), Oldest("oldest", "Oldest"), Recalled("recalled", "Last recalled"),
    Used("used", "Most recalled"), Confidence("confidence", "Confidence"), Title("title", "Title"),
}

/** Whose recall is asked for: what a prompt recalls when a turn starts, or what the session's /cognitive-memory lists. */
enum class RecallScope(val wire: String, val label: String) { Turn("turn", "A turn"), Command("command", "/cognitive-memory") }

/** What a list can be narrowed by, in the gateway's order, with the name each is shown under. */
val MEMORY_FACETS = listOf("type" to "Type", "verification" to "Verification", "source" to "Source", "tag" to "Tag")

/** A facet's value and how many memories choosing it would list. */
data class MemoryFacetValue(val value: String, val count: Int)

/** What a recall's score weighed, each 0–1; the penalties are multipliers, 1 unless they applied. */
data class RecallFactors(
    val semantic: Double, val symbolic: Double, val recency: Double, val accessRecency: Double, val confidence: Double,
    val verification: Double, val usage: Double, val architecture: Double, val speculativePenalty: Double, val stalePenalty: Double,
) {
    companion object {
        fun parse(j: JSONObject) = RecallFactors(
            j.getDouble("semantic"), j.getDouble("symbolic"), j.getDouble("recency"), j.getDouble("accessRecency"), j.getDouble("confidence"),
            j.getDouble("verification"), j.getDouble("usage"), j.getDouble("architecture"), j.getDouble("speculativePenalty"), j.getDouble("stalePenalty"),
        )
    }
}

/**
 * One memory of a project as GatPi-Harness saved it. [recalledAt] is null until a session recalls it; [score] and
 * [factors] come with a recall. [clipped]: part of it is longer than the gateway sends, so it can be removed but not rewritten.
 */
data class Memory(
    val id: String, val type: String, val title: String, val content: String, val tags: List<String>, val paths: List<String>, val symbols: List<String>,
    val createdAt: Long, val updatedAt: Long, val recalledAt: Long?, val recalls: Int, val confidence: Double, val verification: String, val source: String,
    val architectureWeight: Double, val speculative: Boolean, val expiresAt: Long?, val score: Double?, val factors: RecallFactors?, val clipped: Boolean = false,
) {
    companion object {
        fun parse(j: JSONObject) = Memory(
            j.getString("id"), j.getString("type"), j.getString("title"), j.getString("content"), j.strings("tags"), j.strings("paths"), j.strings("symbols"),
            j.getLong("createdAt"), j.getLong("updatedAt"), j.long("recalledAt"), j.getInt("recalls"), j.getDouble("confidence"), j.getString("verification"), j.getString("source"),
            j.getDouble("architectureWeight"), j.getBoolean("speculative"), j.long("expiresAt"), j.number("score"), j.optJSONObject("factors")?.let(RecallFactors::parse),
            j.getBoolean("clipped"),
        )
        private fun JSONObject.strings(key: String): List<String> = getJSONArray(key).let { a -> (0 until a.length()).map(a::getString) }
    }
}

/**
 * A page of a project's memories as the gateway found or recalled them. [savedAt] is null when the project has
 * no memory; [error] says why one that exists could not be read. [matched] counts what the question matches, of
 * which [rows] starts at [offset]. [readOnly] says why the memories cannot be changed now: a session open in the
 * project would save its own copy over the change.
 */
data class MemoryPage(
    val savedAt: Long?, val error: String?, val total: Int, val skipped: Int, val matched: Int,
    val facets: Map<String, List<MemoryFacetValue>>, val offset: Int, val rows: List<Memory>, val readOnly: String? = null,
) {
    companion object {
        fun parse(j: JSONObject): MemoryPage {
            val facets = j.getJSONObject("facets")
            return MemoryPage(
                j.long("savedAt"), j.text("error"), j.getInt("total"), j.getInt("skipped"), j.getInt("matched"),
                MEMORY_FACETS.associate { (facet, _) -> facet to facets.getJSONArray(facet).objects().map { MemoryFacetValue(it.getString("value"), it.getInt("count")) } },
                j.getInt("offset"), j.getJSONArray("rows").objects().map(Memory::parse), j.text("readOnly"),
            )
        }
    }
}

/**
 * What the Memories page asks: the memories in which every word of [text] occurs and which match [filters]
 * (a facet to its one value) in [sort] order, or, with [recall], what a session would recall for [text] as a prompt.
 */
data class MemoryQuery(val text: String = "", val filters: Map<String, String> = emptyMap(), val sort: MemorySort = MemorySort.Newest, val recall: RecallScope? = null) {
    /** A recall needs a prompt; a list does not need a text. */
    val answerable: Boolean get() = recall == null || text.isNotBlank()

    /** The gateway's request for the page starting at [offset]. */
    fun request(offset: Int): JSONObject =
        if (recall != null) JSONObject().put("mode", "recall").put("text", text.trim()).put("scope", recall.wire)
        else JSONObject().put("mode", "find").put("text", text.trim()).put("filters", JSONObject(filters)).put("sort", sort.wire)
            .put("offset", offset).put("limit", MEMORY_PAGE_SIZE)
}

/** What a person writes of a memory. [tags] is the words as typed, apart by blanks or commas. */
data class MemoryDraft(
    val type: String = "semantic", val title: String = "", val content: String = "", val tags: String = "",
    val verification: String = "verified", val confidence: Double = 0.9,
) {
    val tagList: List<String> get() = tags.split(Regex("[\\s,]+")).filter { it.isNotEmpty() }.distinct()

    /** Why the host would not keep this, as far as the phone can tell; the host checks it against the project's other memories. */
    fun problem(): String? = when {
        title.isBlank() -> "Give the memory a title"
        title.trim().length > MEMORY_TITLE_MAX -> "The title is longer than $MEMORY_TITLE_MAX characters"
        content.isBlank() -> "Give the memory a text"
        content.trim().length > MEMORY_CONTENT_MAX -> "The text is longer than %,d characters".format(MEMORY_CONTENT_MAX)
        tagList.size > MEMORY_TAGS_MAX -> "A memory has at most $MEMORY_TAGS_MAX tags"
        tagList.any { it.length > MEMORY_TAG_MAX } -> "A tag is one word of at most $MEMORY_TAG_MAX characters"
        else -> null
    }

    fun wire(): JSONObject = JSONObject().put("type", type).put("title", title.trim()).put("content", content.trim())
        .put("tags", JSONArray(tagList)).put("verification", verification).put("confidence", confidence)

    companion object {
        /** [memory] as it would be written again unchanged. */
        fun of(memory: Memory) = MemoryDraft(memory.type, memory.title, memory.content, memory.tags.joinToString(" "), memory.verification, memory.confidence)
    }
}

/**
 * A memory added, rewritten or removed. A change to a memory names it as the page listed it: the host does not
 * write over one that changed since.
 */
sealed interface MemoryChange {
    /** The action as the receipt and the status line name it. */
    val description: String
    fun wire(): JSONObject

    data class Add(val draft: MemoryDraft) : MemoryChange {
        override val description get() = "Memory add"
        override fun wire(): JSONObject = JSONObject().put("kind", "add").put("draft", draft.wire())
    }
    data class Update(val memory: Memory, val draft: MemoryDraft) : MemoryChange {
        override val description get() = "Memory edit"
        override fun wire(): JSONObject = JSONObject().put("kind", "update").put("id", memory.id).put("updatedAt", memory.updatedAt).put("draft", draft.wire())
    }
    data class Remove(val memory: Memory) : MemoryChange {
        override val description get() = "Memory remove"
        override fun wire(): JSONObject = JSONObject().put("kind", "remove").put("id", memory.id).put("updatedAt", memory.updatedAt)
    }
}

/** A memory being written: a new one, or [memory] rewritten. [error] is why the last save was not kept. */
data class MemoryEdit(val memory: Memory? = null, val draft: MemoryDraft = memory?.let(MemoryDraft::of) ?: MemoryDraft(), val saving: Boolean = false, val error: String? = null) {
    /** What saving asks of the host. */
    val change: MemoryChange get() = if (memory == null) MemoryChange.Add(draft) else MemoryChange.Update(memory, draft)
}

/** The Memories page of one project: what it asks, the rows answered so far, and whether an answer is on its way. */
data class MemoriesView(
    val project: Project, val query: MemoryQuery = MemoryQuery(), val page: MemoryPage? = null, val rows: List<Memory> = emptyList(),
    val loading: Boolean = false, val error: String? = null,
) {
    /** Why this project's memories cannot be changed now, as the last answer said. */
    val readOnly: String? get() = page?.readOnly
    /**
     * This page asking [next]. The rows shown stay until the answer replaces them, unless they answer the other
     * kind of question: a list is not a recall.
     */
    fun asking(next: MemoryQuery): MemoriesView =
        if ((next.recall == null) == (query.recall == null)) copy(query = next) else copy(query = next, page = null, rows = emptyList())
    /** Where the next page of a list starts: after what the last answer ended with. */
    val nextOffset: Int get() = page?.let { it.offset + it.rows.size } ?: 0
    /** Matches the gateway has yet to send. */
    val remaining: Int get() = if (query.recall != null) 0 else ((page?.matched ?: 0) - nextOffset).coerceAtLeast(0)
}
