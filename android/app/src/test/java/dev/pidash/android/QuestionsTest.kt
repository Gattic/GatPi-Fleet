package dev.pidash.android

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Decodes the host's real question projection, shared with the server checks through api/fixtures. */
class QuestionsTest {
    private fun fixture() = JSONObject(javaClass.classLoader!!.getResource("questions.json")!!.readText())

    @Test fun questionsAskedTogetherArriveOldestFirstWithEveryOption() {
        val detail = Detail.parse(fixture())
        assertEquals(listOf("question-5d0c7f4e-2a61-4b9e-9f13-0c8e2d1a7b34", "question-9b47e2d8-6c1a-4f3e-8d25-7a9c0e4b1f62"), detail.questions.map { it.id })
        val first = detail.questions[0]
        assertTrue("the wording is Markdown with its lines", first.text.startsWith("[app/build.gradle.kts](file:///project/app/build.gradle.kts) sets versionCode = 1"))
        assertTrue(first.text.contains("\nHow should the release be versioned?"))
        assertEquals(listOf("1. (Recommended) Bump versionCode to 2 and versionName to 1.0.1", "2. Keep versionCode 1 and versionName 1.0.0", "3. I will specify the versions"), first.options)
        assertEquals(1_700_000_000_000L, first.since)
        assertEquals(2, detail.questions[1].options.size)
    }

    @Test fun aSessionWaitingOnAQuestionNeedsYouAndCanBeAnswered() {
        val session = Detail.parse(fixture()).session
        assertEquals("needs-you", session.status)
        assertEquals("needs you", session.statusLabel)
        assertNull("an answer is available while a question is pending", session.commands["question"])
    }

    @Test fun aHostWithoutPendingQuestionsShowsNone() {
        assertEquals(emptyList<Question>(), Detail.parse(fixture().put("questions", JSONArray())).questions)
        assertEquals(emptyList<Question>(), Detail.parse(fixture().apply { remove("questions") }).questions)
    }

    @Test fun anAnswerNamesTheOptionByIndexAndDecliningSendsAnExplicitNull() {
        val chosen = questionCommand("question-1", 2)
        assertEquals("question", chosen.getString("kind"))
        assertEquals("question-1", chosen.getString("id"))
        assertEquals(2, chosen.getInt("option"))
        val declined = questionCommand("question-1", null)
        assertTrue("the gateway requires the field, so declining sends null rather than omitting it", declined.has("option"))
        assertTrue(declined.isNull("option"))
    }
}
