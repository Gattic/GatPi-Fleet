package dev.pidash.android

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertTrue
import java.math.BigDecimal

/** [actual] says what [expected] says, whatever order its keys are written in. */
internal fun assertJson(expected: String, actual: JSONObject) = assertTrue(actual.toString(), sameJson(JSONObject(expected), actual))

// Not JSONObject.similar: unit tests compile against the Android SDK's org.json, which lacks it, and
// run against org.json:json. Only what both share is used here. Numbers compare by value, as similar
// does, so 1, 1L and 1.0 agree.
private fun sameJson(expected: Any?, actual: Any?): Boolean = when (expected) {
    is JSONObject -> actual is JSONObject && expected.length() == actual.length() &&
        expected.keys().asSequence().all { actual.has(it) && sameJson(expected.get(it), actual.get(it)) }
    is JSONArray -> actual is JSONArray && expected.length() == actual.length() &&
        (0 until expected.length()).all { sameJson(expected.get(it), actual.get(it)) }
    is Number -> actual is Number && BigDecimal(expected.toString()).compareTo(BigDecimal(actual.toString())) == 0
    else -> expected == actual
}
