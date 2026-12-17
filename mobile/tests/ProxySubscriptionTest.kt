package com.honmameiko.goodshunter

import org.json.JSONObject
import java.util.Base64
import java.io.File

// Plain JVM fixture. Optionally provide an output directory for xray run -test.
fun main(args: Array<String>) {
  val id = "11111111-1111-4111-8111-111111111111"
  val key = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32) { it.toByte() })
  val vmess = JSONObject().put("v", "2").put("net", "tcp").put("aid", 0).put("id", id)
    .put("add", "node.example").put("port", "443").put("ps", "VM 示例").put("scy", "auto")
  fun encoded(text: String) = Base64.getEncoder().withoutPadding().encodeToString(text.toByteArray())
  val raw = listOf(
    "vless://$id@node.example:1111?type=tcp#%E6%97%A5%E6%9C%AC%2001",
    "vless://$id@node.example:443?type=tcp&security=reality&sni=host.example&pbk=$key&fp=chrome&flow=xtls-rprx-vision&sid=fa01#JP",
    "vmess://" + encoded(vmess.toString()),
    "trojan://fixture@node.example:443?security=tls&sni=host.example#TLS",
    "vless://$id@node.example:443?type=ws#unsupported",
    "vless://$id@node.example:443?security=reality#missing-key",
    "vmess://malformed",
  ).joinToString("\r\n")
  val nodes = parseSubscription(encoded(raw).chunked(76).joinToString("\n"))
  check(nodes.length() == 4 && parseSubscription(raw).length() == 4)
  check(nodes.getJSONObject(0).getString("name") == "日本 01")
  check(nodes.getJSONObject(1).getJSONObject("outbound").getJSONObject("streamSettings")
    .getJSONObject("realitySettings").getString("shortId") == "fa01")
  check(nodes.getJSONObject(2).getString("name") == "VM 示例")
  check(runCatching { parseSubscription(encoded("<html>error</html>")) }.isFailure)
  check(directHost("www.goofish.com", null) && directHost("img.alicdn.com", null))
  check(directHost("app.example", "app.example") && !directHost("cdn.app.example", "app.example"))
  check(!directHost("notgoofish.com", null) && !directHost("img.external.example", null))
  for (i in 0 until nodes.length()) {
    val config = xrayConfig(nodes.getJSONObject(i), 17891)
    check(config.getJSONArray("inbounds").getJSONObject(0).getString("listen") == "127.0.0.1")
    check(config.getJSONArray("outbounds").getJSONObject(0).getString("protocol") == "blackhole")
    if (args.isNotEmpty()) File(args[0], "node-$i.json").writeText(config.toString())
  }
  println("Proxy subscription fixtures passed")
}
