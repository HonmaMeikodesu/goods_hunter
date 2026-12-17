package com.honmameiko.goodshunter

import okio.ByteString.Companion.decodeBase64
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder

// Non-market service APIs and domestic marketplace resources stay local.
internal val directDomains = listOf("goofish.com", "alicdn.com", "taobao.com", "alibaba.com", "alipay.com",
  "tbcdn.cn", "mmstat.com", "localhost")

internal fun directHost(host: String, service: String?): Boolean {
  val name = host.lowercase().trimEnd('.')
  return name == service || name == "127.0.0.1" || name == "10.0.2.2" || name == "[::1]" ||
    directDomains.any { name == it || name.endsWith(".$it") }
}

private fun decode(value: String) = URLDecoder.decode(value.replace("+", "%2B"), "UTF-8")
private fun unbase64(value: String) = requireNotNull(value.decodeBase64()).utf8()
private val uuid = Regex("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
private val hostname = Regex("[a-zA-Z0-9.:_-]{1,253}")

// Build our own Xray config. The subscription cannot supply routing rules,
// listeners, executable paths, TLS verification overrides or arbitrary JSON.
private fun parseNode(line: String): JSONObject {
  require(line.length <= 8192)
  val protocol = line.substringBefore("://").lowercase()
  require(protocol in setOf("vless", "vmess", "trojan"))
  val address: String
  val port: Int
  val credential: String
  val name: String
  val params: Map<String, String>
  if (protocol == "vmess" && '@' !in line) {
    val vm = JSONObject(unbase64(line.substringAfter("://").substringBefore('#')))
    address = vm.getString("add")
    port = vm.getInt("port")
    credential = vm.getString("id")
    name = vm.optString("ps")
    require(vm.optInt("aid", 0) == 0 && vm.optString("type") in listOf("", "none"))
    params = mapOf("type" to vm.optString("net", "tcp"), "security" to vm.optString("tls"),
      "sni" to vm.optString("sni").ifBlank { vm.optString("host") }, "encryption" to vm.optString("scy", "auto"))
  } else {
    val uri = URI(line.substringBefore('#'))
    address = requireNotNull(uri.host).removeSurrounding("[", "]")
    port = uri.port
    credential = requireNotNull(uri.userInfo)
    name = decode(line.substringAfter('#', ""))
    params = uri.rawQuery.orEmpty().split('&').associate { decode(it.substringBefore('=')) to decode(it.substringAfter('=', "")) }
  }
  require(address.matches(hostname) && port in 1..65535 && credential.isNotBlank())
  require(params["type"].orEmpty() in listOf("", "tcp", "raw") && params["headerType"].orEmpty() in listOf("", "none"))
  val security = params["security"].orEmpty().ifEmpty { if (protocol == "trojan") "tls" else "none" }
  val stream = JSONObject().put("network", "tcp").put("security", security)
  val sni = params["sni"].orEmpty().ifEmpty { address }
  require(sni.matches(hostname))
  when (security) {
    "none" -> require(protocol != "trojan")
    "tls" -> stream.put("tlsSettings", JSONObject().put("serverName", sni))
    "reality" -> {
      val key = requireNotNull(params["pbk"])
      val sid = params["sid"].orEmpty()
      require(protocol == "vless" && key.decodeBase64()?.size == 32 && sid.matches(Regex("([a-fA-F0-9]{2}){0,8}")))
      stream.put("realitySettings", JSONObject().put("serverName", sni).put("publicKey", key).put("shortId", sid)
        .put("fingerprint", params["fp"].orEmpty().ifEmpty { "chrome" }).put("spiderX", params["spx"].orEmpty()))
    }
    else -> error("unsupported security")
  }
  val server = JSONObject().put("address", address).put("port", port)
  val settings = JSONObject()
  if (protocol == "trojan") {
    settings.put("servers", JSONArray().put(server.put("password", credential)))
  } else {
    require(uuid.matches(credential))
    val user = JSONObject().put("id", credential)
    val cipher = params["encryption"].orEmpty()
    if (protocol == "vless") {
      val flow = params["flow"].orEmpty()
      require(cipher in listOf("", "none") && (flow.isEmpty() || (flow == "xtls-rprx-vision" && security != "none")))
      user.put("encryption", "none").put("flow", flow)
    } else {
      require(cipher in listOf("", "auto", "aes-128-gcm", "chacha20-poly1305"))
      user.put("security", cipher.ifEmpty { "auto" }).put("alterId", 0)
    }
    settings.put("vnext", JSONArray().put(server.put("users", JSONArray().put(user))))
  }
  val outbound = JSONObject().put("tag", "market").put("protocol", protocol).put("settings", settings).put("streamSettings", stream)
  val label = name.filterNot { it.isISOControl() }.trim().take(80).ifEmpty { "未命名节点" }
  return JSONObject().put("name", label).put("protocol", protocol.uppercase() + if (security == "none") " / TCP" else " / " + security.uppercase())
    .put("outbound", outbound)
}

internal fun parseSubscription(body: String): JSONArray {
  val content = body.trim().removePrefix("\uFEFF")
  val list = if (content.contains("://")) content else unbase64(content)
  val nodes = JSONArray()
  list.lineSequence().map(String::trim).filter(String::isNotEmpty).distinct().take(1024).forEach { line ->
    runCatching { parseNode(line) }.getOrNull()?.let { nodes.put(it) }
  }
  require(nodes.length() > 0)
  return nodes
}

internal fun xrayConfig(node: JSONObject, port: Int): JSONObject {
  val inbound = JSONObject().put("protocol", "http").put("listen", "127.0.0.1").put("port", port)
  val deny = JSONObject().put("protocol", "blackhole").put("tag", "deny")
  val skip = JSONObject().put("type", "field").put("outboundTag", "deny")
    .put("domain", JSONArray(directDomains.map { "domain:$it" }))
  // Accept web destinations only. Do not forward raw IPs or local names to the node.
  val route = JSONObject().put("type", "field").put("outboundTag", "market").put("port", "80,443")
    .put("domain", JSONArray().put("regexp:^[a-zA-Z0-9._-]+[.][a-zA-Z][a-zA-Z0-9-]*[.]?$"))
  return JSONObject().put("log", JSONObject().put("loglevel", "none")).put("inbounds", JSONArray().put(inbound))
    .put("outbounds", JSONArray().put(deny).put(node.getJSONObject("outbound")))
    .put("routing", JSONObject().put("rules", JSONArray().put(skip).put(route)))
}
