package dev.mhaway.oi.companion.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** RELEASE-PKG-BC03: malformed Gateway responses are handled, never
 *  crash the client. */
class FrameParserTest {

    @Test
    fun welcomeFrame() {
        val frame = FrameParser.parse("""{"type":"welcome","ok":true,"nodeId":"ab12cd34","protocol":1}""")
        assertTrue(frame is GatewayFrame.Welcome)
        frame as GatewayFrame.Welcome
        assertTrue(frame.ok)
        assertEquals("ab12cd34", frame.nodeId)
    }

    @Test
    fun welcomeRefusal() {
        val frame = FrameParser.parse("""{"type":"welcome","ok":false}""") as GatewayFrame.Welcome
        assertFalse(frame.ok)
    }

    @Test
    fun rpcResultFrame() {
        val frame = FrameParser.parse("""{"type":"rpc:res","id":"c1","result":{"ok":true}}""") as GatewayFrame.RpcRes
        assertEquals("c1", frame.id)
        assertFalse(frame.hasError)
        assertTrue(frame.result is org.json.JSONObject)
    }

    @Test
    fun rpcErrorFrame() {
        val frame = FrameParser.parse("""{"type":"rpc:res","id":"c2","error":"chat.send refused"}""") as GatewayFrame.RpcRes
        assertTrue(frame.hasError)
        assertEquals("chat.send refused", frame.error)
    }

    @Test
    fun rpcRequestFrameWithoutParams() {
        val frame = FrameParser.parse("""{"type":"rpc:req","id":"g1","method":"ping"}""") as GatewayFrame.RpcReq
        assertEquals("ping", frame.method)
        assertEquals(0, frame.params.length())
    }

    @Test
    fun toolInvokeRequestFrame() {
        val frame = FrameParser.parse("""{"type":"rpc:req","id":"g2","method":"tool.invoke","params":{"tool":"notify","args":{"title":"t","body":"b"}}}""") as GatewayFrame.RpcReq
        assertEquals("tool.invoke", frame.method)
        assertEquals("notify", frame.params.optString("tool"))
    }

    @Test
    fun eventFrame() {
        val frame = FrameParser.parse("""{"type":"event","topic":"sessions.changed","data":{"sessionId":"main"}}""") as GatewayFrame.Event
        assertEquals("sessions.changed", frame.topic)
        assertEquals("main", frame.data.optString("sessionId"))
    }

    @Test
    fun malformedFramesAreClassifiedNotThrown() {
        assertEquals(GatewayFrame.Malformed, FrameParser.parse("}{ not json"))
        assertEquals(GatewayFrame.Malformed, FrameParser.parse(""))
        assertEquals(GatewayFrame.Malformed, FrameParser.parse("[1,2,3]"))
    }

    @Test
    fun unknownFrameTypesAreForwardCompatible() {
        assertEquals(GatewayFrame.Unknown, FrameParser.parse("""{"type":"future:frame","x":1}"""))
    }
}
