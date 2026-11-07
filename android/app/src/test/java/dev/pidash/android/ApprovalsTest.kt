package dev.pidash.android

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Decodes the host's real approval projection, shared with the server checks through api/fixtures. */
class ApprovalsTest {
    private fun fixture() = JSONObject(javaClass.classLoader!!.getResource("approvals.json")!!.readText())

    @Test fun pendingApprovalsCarryTheIdTheHostAnswers() {
        val detail = Detail.parse(fixture())
        assertEquals(listOf("approval-3f1c9a", "approval-9a0207"), detail.approvals.map { it.id })
        assertEquals("Policy approval required", detail.approvals[0].title)
        assertEquals("bash: rm -rf build\noutside-repo-write: /tmp/report", detail.approvals[0].detail)
        assertEquals(1_700_000_000_000L, detail.approvals[0].since)
        assertEquals(1_700_000_300_000L, detail.approvals[0].expiresAt)
        assertNull(detail.approvals[1].detail)
        assertNull("an answer is available while a request is pending", detail.session.commands["approval"])
    }

    @Test fun aHostWithoutPendingApprovalsShowsNone() {
        assertEquals(emptyList<Approval>(), Detail.parse(fixture().put("approvals", JSONObject.NULL)).approvals)
        assertEquals(emptyList<Approval>(), Detail.parse(fixture().apply { remove("approvals") }).approvals)
    }

    @Test fun approvalsArriveWithDetailAndClearOnceAnswered() {
        val session = Session.parse(fixture())
        val selected = Dashboard(epoch = "epoch", seq = 1, connected = true, sessions = listOf(session), selected = session.id)
        val pending = reduceFrame(selected, JSONObject().put("version", 1).put("epoch", "epoch").put("seq", 2).put("at", 2)
            .put("type", "detail").put("id", session.id).put("detail", fixture()), 2)
        assertEquals(2, pending.detail!!.approvals.size)
        val answered = reduceFrame(pending, JSONObject().put("version", 1).put("epoch", "epoch").put("seq", 3).put("at", 3)
            .put("type", "detail").put("id", session.id).put("detail", fixture().put("approvals", JSONArray())), 3)
        assertEquals(emptyList<Approval>(), answered.detail!!.approvals)
    }
}
