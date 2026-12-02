/*
 * Larpable preview WebSocket shim — served verbatim at /__preview__/ws-shim.js.
 *
 * WHY THIS EXISTS
 *   A preview iframe shows a guest dev server at
 *   https://<app-origin>/__preview__/port-<P>/<path>. The preview service worker forwards the
 *   iframe's HTTP requests to the Larpable page that runs the Linux VM, but a service worker
 *   cannot intercept `new WebSocket()`. Every HTML document served on a port route therefore
 *   gets this classic script injected as the first thing in <head>. It replaces
 *   `window.WebSocket` with a spec-shaped class that tunnels the connection to the app page
 *   (the "bridge") over a MessageChannel, so HMR sockets and app sockets reach the guest.
 *
 * URL MAPPING (decided once, in the constructor)
 *   The URL is resolved like the spec (`new URL(url, document.baseURI)`, http→ws, https→wss,
 *   other schemes or a fragment → SyntaxError), then:
 *   1. host === the app's host: `/__preview__/port-Q/rest` → guest port Q, path `/rest`;
 *      any other path → this frame's own port P (from location.pathname), or native if the
 *      document is not on a port route.
 *   2. hostname localhost / 127.0.0.1 / [::1] → guest port from the URL (default 80 for ws:,
 *      443 for wss:), path = pathname + search.
 *   3. anything else → the browser's native WebSocket, untouched.
 *
 * PROTOCOL (version 1; the bridge implements the other side)
 *   shim → target window (window.top if framed, else window.opener), targetOrigin = appOrigin:
 *     { type: "larpable:ws:open", version: 1, id, url, port, path, protocols } + [port2]
 *   bridge → shim on the port:
 *     {t:"accepted"}                         bridge exists (else error+close 1006 after 5 s)
 *     {t:"open", protocol, extensions}       → OPEN, `open` event
 *     {t:"message", data, bytes}             → `message` event, then {t:"ack", bytes} back
 *     {t:"sent", bytes}                      → bufferedAmount -= bytes
 *     {t:"error", message}                   → `error` event
 *     {t:"close", code, reason, wasClean}    → CLOSED, `close` event, port closed
 *   shim → bridge on the port:
 *     {t:"send", data: string | ArrayBuffer} (the ArrayBuffer is a private copy, transferred)
 *     {t:"close", code?, reason?}
 *   On `pagehide` every live socket posts {t:"close", code:1001, reason:""} and closes its port.
 *
 * SECURITY
 *   The shim only ever posts to the top/opener window with targetOrigin = this document's own
 *   origin (the app origin), so a foreign top window never receives a request. Non-local URLs
 *   are handed to the native WebSocket untouched. Nothing is added to `window` except
 *   `WebSocket` and one non-enumerable marker used as the install guard.
 *
 * TEST SEAM
 *   The marker's value is a frozen `{ version, install }`. `install(win)` installs the shim on
 *   the window-like object it is given and uses nothing but that object's own properties
 *   (location, document, top, opener, MessageChannel, setTimeout, ...). The auto-install at the
 *   bottom passes the real `window`. Tests call `install()` on a stand-in window whose `top`
 *   is a fake bridge, because jsdom has no MessageChannel and cannot transfer ports. Calling it
 *   gives a page nothing it does not already have: it only changes the object passed in.
 */
(function () {
  "use strict";

  var MARKER = "__larpableWsShim";
  var ACCEPT_TIMEOUT_MS = 5000;
  var PORT_ROUTE = /^\/__preview__\/port-([1-9][0-9]{0,4})(\/|$)/;
  var TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
  var LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

  function portFromRoute(pathname) {
    var m = PORT_ROUTE.exec(pathname);
    if (!m) return null;
    var n = Number(m[1]);
    return n <= 65535 ? { port: n, rest: pathname.slice(m[0].length - m[2].length) || "/" } : null;
  }

  function install(win) {
    if (Object.prototype.hasOwnProperty.call(win, MARKER)) return false;

    var NativeWebSocket = win.WebSocket;
    var appOrigin = win.location.origin;
    var appHost = win.location.host;
    var frameRoute = portFromRoute(win.location.pathname);
    var framePort = frameRoute ? frameRoute.port : null;
    var encoder = new win.TextEncoder();
    var internals = new WeakMap();
    var live = new Set();

    function syntaxError(message) {
      return new win.DOMException(message, "SyntaxError");
    }

    function randomId() {
      if (win.crypto && typeof win.crypto.randomUUID === "function") return win.crypto.randomUUID();
      return Math.random().toString(36).slice(2) + Date.now().toString(36);
    }

    function resolve(url) {
      var parsed;
      try {
        parsed = new win.URL(String(url), win.document.baseURI);
      } catch (_) {
        throw syntaxError("Failed to construct 'WebSocket': The URL '" + url + "' is invalid.");
      }
      if (parsed.protocol === "http:") parsed.protocol = "ws:";
      else if (parsed.protocol === "https:") parsed.protocol = "wss:";
      if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
        throw syntaxError(
          "Failed to construct 'WebSocket': The URL's scheme must be either 'http', 'https', 'ws', or 'wss'. '" +
            parsed.protocol +
            "' is not allowed.",
        );
      }
      if (parsed.href.indexOf("#") !== -1) {
        throw syntaxError(
          "Failed to construct 'WebSocket': The URL contains a fragment identifier ('" +
            parsed.hash +
            "'). Fragment identifiers are not allowed in WebSocket URLs.",
        );
      }
      return parsed;
    }

    /** The guest (port, path) the URL means, or null for the native WebSocket. */
    function mapToGuest(parsed) {
      if (parsed.host === appHost) {
        var route = portFromRoute(parsed.pathname);
        if (route) return { port: route.port, path: route.rest + parsed.search };
        if (framePort !== null) return { port: framePort, path: parsed.pathname + parsed.search };
        return null;
      }
      if (LOCAL_HOSTS.indexOf(parsed.hostname) !== -1) {
        var port = parsed.port ? Number(parsed.port) : parsed.protocol === "wss:" ? 443 : 80;
        return { port: port, path: parsed.pathname + parsed.search };
      }
      return null;
    }

    function normalizeProtocols(protocols) {
      if (protocols === undefined) return [];
      var list =
        typeof protocols === "string" || protocols == null || typeof protocols[Symbol.iterator] !== "function"
          ? [String(protocols)]
          : Array.from(protocols, String);
      var seen = new Set();
      for (var i = 0; i < list.length; i++) {
        if (!TOKEN.test(list[i])) {
          throw syntaxError("Failed to construct 'WebSocket': The subprotocol '" + list[i] + "' is invalid.");
        }
        if (seen.has(list[i])) {
          throw syntaxError(
            "Failed to construct 'WebSocket': The subprotocol '" + list[i] + "' is duplicated.",
          );
        }
        seen.add(list[i]);
      }
      return list;
    }

    function bridgeTarget() {
      if (win.top && win.top !== win) return win.top;
      return win.opener || null;
    }

    function readBlob(blob) {
      if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
      return new Promise(function (resolveRead, rejectRead) {
        var reader = new win.FileReader();
        reader.onload = function () {
          resolveRead(reader.result);
        };
        reader.onerror = function () {
          rejectRead(reader.error);
        };
        reader.readAsArrayBuffer(blob);
      });
    }

    function isArrayBuffer(value) {
      return Object.prototype.toString.call(value) === "[object ArrayBuffer]";
    }

    function makeCloseEvent(code, reason, wasClean) {
      var init = { code: code, reason: reason, wasClean: wasClean };
      if (typeof win.CloseEvent === "function") return new win.CloseEvent("close", init);
      var ev = new win.Event("close");
      Object.defineProperties(ev, {
        code: { value: code, enumerable: true },
        reason: { value: reason, enumerable: true },
        wasClean: { value: wasClean, enumerable: true },
      });
      return ev;
    }

    /** Releases the channel and timer; the socket is CLOSED afterwards. */
    function teardown(s) {
      s.readyState = 3;
      live.delete(s.socket);
      if (s.timer !== null) {
        win.clearTimeout(s.timer);
        s.timer = null;
      }
      if (s.port) {
        s.port.onmessage = null;
        s.port.close();
        s.port = null;
      }
    }

    /** A connection that failed locally: error, then close 1006, as browsers report it. */
    function fail(s) {
      if (s.readyState === 3) return;
      teardown(s);
      s.socket.dispatchEvent(new win.Event("error"));
      s.socket.dispatchEvent(makeCloseEvent(1006, "", false));
    }

    function post(s, message, transfer) {
      if (s.port) s.port.postMessage(message, transfer || []);
    }

    /** Posts queued sends/closes in order; a Blob holds the queue until it has been read. */
    function flush(s) {
      while (s.queue.length && s.queue[0].ready) {
        var item = s.queue.shift();
        if (item.message) post(s, item.message, item.transfer);
      }
    }

    function enqueue(s, message, transfer) {
      s.queue.push({ ready: true, message: message, transfer: transfer });
      flush(s);
    }

    function onPortMessage(s, ev) {
      var msg = ev.data;
      if (!msg || typeof msg !== "object" || s.readyState === 3) return;
      var socket = s.socket;
      switch (msg.t) {
        case "accepted":
          if (s.timer !== null) {
            win.clearTimeout(s.timer);
            s.timer = null;
          }
          break;
        case "open":
          if (s.readyState !== 0) break;
          if (s.timer !== null) {
            win.clearTimeout(s.timer);
            s.timer = null;
          }
          s.protocol = typeof msg.protocol === "string" ? msg.protocol : "";
          s.extensions = typeof msg.extensions === "string" ? msg.extensions : "";
          s.readyState = 1;
          socket.dispatchEvent(new win.Event("open"));
          break;
        case "message": {
          if (s.readyState === 1) {
            var data = msg.data;
            if (typeof data !== "string" && s.binaryType === "blob") data = new win.Blob([data]);
            socket.dispatchEvent(new win.MessageEvent("message", { data: data, origin: s.origin }));
          }
          post(s, { t: "ack", bytes: msg.bytes });
          break;
        }
        case "sent":
          s.bufferedAmount = Math.max(0, s.bufferedAmount - (Number(msg.bytes) || 0));
          break;
        case "error":
          if (!s.warned) {
            s.warned = true;
            win.console.warn("Larpable preview WebSocket " + s.url + ": " + msg.message);
          }
          socket.dispatchEvent(new win.Event("error"));
          break;
        case "close":
          teardown(s);
          socket.dispatchEvent(
            makeCloseEvent(
              typeof msg.code === "number" ? msg.code : 1005,
              typeof msg.reason === "string" ? msg.reason : "",
              msg.wasClean === true,
            ),
          );
          break;
        default:
          break;
      }
    }

    function handlerProperty(type) {
      return {
        configurable: true,
        enumerable: true,
        get: function () {
          var s = internals.get(this);
          return s.handlers[type] ? s.handlers[type].value : null;
        },
        set: function (value) {
          var s = internals.get(this);
          var slot = s.handlers[type];
          if (typeof value !== "function") {
            if (slot) {
              this.removeEventListener(type, slot.listener);
              s.handlers[type] = null;
            }
            return;
          }
          if (slot) {
            slot.value = value;
            return;
          }
          slot = { value: value, listener: null };
          slot.listener = function (event) {
            return slot.value.call(this, event);
          };
          s.handlers[type] = slot;
          this.addEventListener(type, slot.listener);
        },
      };
    }

    class LarpableWebSocket extends win.EventTarget {
      constructor(url, protocols) {
        if (arguments.length === 0) {
          throw new TypeError("Failed to construct 'WebSocket': 1 argument required, but only 0 present.");
        }
        var parsed = resolve(url);
        var list = normalizeProtocols(protocols);
        var guest = mapToGuest(parsed);
        if (!guest) {
          return protocols === undefined
            ? new NativeWebSocket(parsed.href)
            : new NativeWebSocket(parsed.href, protocols);
        }
        super();
        var s = {
          socket: this,
          url: parsed.href,
          origin: parsed.protocol + "//" + parsed.host,
          readyState: 0,
          protocol: "",
          extensions: "",
          binaryType: "blob",
          bufferedAmount: 0,
          handlers: Object.create(null),
          port: null,
          timer: null,
          queue: [],
          warned: false,
        };
        internals.set(this, s);
        live.add(this);

        var target = bridgeTarget();
        if (!target) {
          win.console.warn(
            "Larpable: this preview's WebSocket to " +
              parsed.href +
              " needs the Larpable tab that runs the machine; open the preview from Larpable.",
          );
          Promise.resolve().then(function () {
            fail(s);
          });
          return;
        }
        var channel = new win.MessageChannel();
        s.port = channel.port1;
        s.port.onmessage = function (ev) {
          onPortMessage(s, ev);
        };
        s.port.start();
        s.timer = win.setTimeout(function () {
          s.timer = null;
          post(s, { t: "close" });
          fail(s);
        }, ACCEPT_TIMEOUT_MS);
        target.postMessage(
          {
            type: "larpable:ws:open",
            version: 1,
            id: randomId(),
            url: parsed.href,
            port: guest.port,
            path: guest.path,
            protocols: list,
          },
          appOrigin,
          [channel.port2],
        );
      }

      get url() {
        return internals.get(this).url;
      }
      get readyState() {
        return internals.get(this).readyState;
      }
      get protocol() {
        return internals.get(this).protocol;
      }
      get extensions() {
        return internals.get(this).extensions;
      }
      get bufferedAmount() {
        return internals.get(this).bufferedAmount;
      }
      get binaryType() {
        return internals.get(this).binaryType;
      }
      set binaryType(value) {
        if (value === "blob" || value === "arraybuffer") internals.get(this).binaryType = value;
      }

      send(data) {
        var s = internals.get(this);
        if (s.readyState === 0) {
          throw new win.DOMException("Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.", "InvalidStateError");
        }
        var open = s.readyState === 1;
        if (typeof win.Blob === "function" && data instanceof win.Blob) {
          s.bufferedAmount += data.size;
          if (!open) return;
          var item = { ready: false, message: null, transfer: null };
          s.queue.push(item);
          readBlob(data).then(
            function (buffer) {
              item.message = { t: "send", data: buffer };
              item.transfer = [buffer];
              item.ready = true;
              flush(s);
            },
            function () {
              item.ready = true;
              flush(s);
            },
          );
          return;
        }
        var payload;
        if (isArrayBuffer(data)) payload = data.slice(0);
        else if (ArrayBuffer.isView(data)) {
          payload = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        }
        if (payload) {
          s.bufferedAmount += payload.byteLength;
          if (open) enqueue(s, { t: "send", data: payload }, [payload]);
          return;
        }
        var text = String(data);
        s.bufferedAmount += encoder.encode(text).byteLength;
        if (open) enqueue(s, { t: "send", data: text });
      }

      close(code, reason) {
        var s = internals.get(this);
        if (code !== undefined) {
          // WebIDL [Clamp] unsigned short.
          code = Math.min(65535, Math.max(0, Math.round(Number(code)) || 0));
          if (code !== 1000 && !(code >= 3000 && code <= 4999)) {
            throw new win.DOMException(
              "Failed to execute 'close' on 'WebSocket': The close code must be either 1000, or between 3000 and 4999. " +
                code +
                " is neither.",
              "InvalidAccessError",
            );
          }
        }
        if (reason !== undefined) {
          reason = String(reason);
          if (encoder.encode(reason).byteLength > 123) {
            throw syntaxError("Failed to execute 'close' on 'WebSocket': The close reason must not be greater than 123 UTF-8 bytes.");
          }
        }
        if (s.readyState >= 2) return;
        var message = { t: "close" };
        if (code !== undefined) message.code = code;
        if (reason !== undefined) message.reason = reason;
        if (s.readyState === 0) {
          s.readyState = 2;
          post(s, message);
          Promise.resolve().then(function () {
            fail(s);
          });
          return;
        }
        s.readyState = 2;
        enqueue(s, message);
      }

      static [Symbol.hasInstance](value) {
        return (
          Function.prototype[Symbol.hasInstance].call(LarpableWebSocket, value) ||
          (typeof NativeWebSocket === "function" && value instanceof NativeWebSocket)
        );
      }
    }

    var constants = { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 };
    Object.keys(constants).forEach(function (name) {
      var desc = { value: constants[name], enumerable: true, writable: false, configurable: false };
      Object.defineProperty(LarpableWebSocket, name, desc);
      Object.defineProperty(LarpableWebSocket.prototype, name, desc);
    });
    ["open", "message", "error", "close"].forEach(function (type) {
      Object.defineProperty(LarpableWebSocket.prototype, "on" + type, handlerProperty(type));
    });
    Object.defineProperty(LarpableWebSocket, "name", { value: "WebSocket" });

    win.addEventListener("pagehide", function () {
      live.forEach(function (socket) {
        var s = internals.get(socket);
        post(s, { t: "close", code: 1001, reason: "" });
        teardown(s);
      });
    });

    Object.defineProperty(win, MARKER, {
      value: Object.freeze({ version: 1, install: install }),
      enumerable: false,
      writable: false,
      configurable: false,
    });
    win.WebSocket = LarpableWebSocket;
    return true;
  }

  install(window);
})();
