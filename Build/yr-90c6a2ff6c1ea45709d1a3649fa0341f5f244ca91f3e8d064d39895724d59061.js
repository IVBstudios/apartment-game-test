/* Yarovsk Pages 1.0. Unity 6.6, Default / Photon. No service worker or external dependencies. */
(function (manifest) {
  "use strict";
  const root = new URL("./", document.baseURI);
  const scope = "yarovsk-pages-v1:" + root.pathname;
  const blockRoot = new URL("Build/parts/cache-v1/", root);
  const blockURL = hash => new URL(hash, blockRoot).href;
  const stats = { total: 0, delivered: 0, cached: 0, network: 0, requests: 0,
    retries: 0, writes: 0, invalid: 0, cache: "pending" };
  const maxAttempts = 4;
  const idleMs = 45000;
  const hex = new Array(256).fill(0).map((_, i) => i.toString(16).padStart(2, "0"));
  const valid = new Set();
  for (const f of manifest.files) {
    stats.total += f.size;
    for (const p of f.parts) for (const hash of p.blocks) valid.add(blockURL(hash));
  }
  async function check(bytes, hash) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    let s = "";
    for (const b of digest) s += hex[b];
    return s === hash;
  }
  function report(message, final) {
    if (!document.body) return;
    let box = document.getElementById("yarovsk-pages-message");
    if (!message) { if (box) box.remove(); return; }
    if (!box) {
      box = document.createElement("div");
      box.id = "yarovsk-pages-message";
      box.setAttribute("role", "status");
      box.style.cssText = "position:fixed;left:50%;bottom:6%;transform:translateX(-50%);z-index:2147483645;" +
        "font:14px/1.45 system-ui,sans-serif;background:#102532f5;color:#f5fbff;text-align:center;" +
        "padding:13px 20px;max-width:85vw;width:max-content;border-radius:10px;box-shadow:0 6px 25px #0005";
      document.body.appendChild(box);
    }
    box.textContent = message;
    if (final) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Повторить";
      btn.style.cssText = "margin-left:14px;border:0;border-radius:6px;padding:8px 14px;background:#54e4c8;color:#102532;cursor:pointer";
      btn.onclick = () => window.location.reload();
      box.appendChild(btn);
    }
  }
  const store = {
    cache: null,
    write: true,
    async open() {
      try {
        this.cache = await window.caches.open(scope);
        stats.cache = "ready";
      } catch (_) { stats.cache = "unavailable"; }
    },
    async read(hash, n) {
      if (!this.cache) return null;
      const key = blockURL(hash);
      try {
        const hit = await this.cache.match(key);
        if (!hit) return null;
        if (hit.headers.get("X-YR-Bytes") === String(n)) {
          const result = new Uint8Array(await hit.arrayBuffer());
          if (result.length === n && await check(result, hash)) return result;
        }
        stats.invalid++;
        await this.cache.delete(key);
      } catch (_) { stats.cache = "read-error"; }
      return null;
    },
    async put(hash, bytes) {
      if (!this.cache || !this.write) return;
      try {
        await this.cache.put(blockURL(hash), new Response(bytes, {
          headers: { "Content-Type":"application/octet-stream", "X-YR-Bytes": String(bytes.length) }
        }));
        stats.writes++;
      } catch (_) {
        // Quota/permissions must not prevent gameplay or clear this origin's other data.
        this.write = false;
        stats.cache = "read-only";
      }
    },
    async prune() {
      if (!this.cache) return;
      try {
        for (const key of await this.cache.keys()) {
          if (key.url.startsWith(blockRoot.href) && !valid.has(key.url)) await this.cache.delete(key);
        }
      } catch (_) { /* Optional, only after successful startup. */ }
    }
  };

  function stopped() { return new DOMException("Загрузка отменена", "AbortError"); }
  function stopIf(signal) { if (signal.aborted) throw stopped(); }
  function pause(ms, signal) {
    return new Promise((resolve, reject) => {
      stopIf(signal);
      function abort() { clearTimeout(id); reject(stopped()); }
      const id = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
      signal.addEventListener("abort", abort, { once:true });
    });
  }

  // Read exactly one bounded block. On interruption, resume at the last verified offset.
  class Transfer {
    constructor(url, signal) {
      this.url = url;
      this.signal = signal;
      this.stop = new AbortController();
      this.abort = () => this.stop.abort();
      signal.addEventListener("abort", this.abort, {once:true});
    }
    async timed(fn) {
      stopIf(this.signal);
      const timer = setTimeout(this.abort, idleMs);
      try { return await fn(); }
      finally { clearTimeout(timer); }
    }
    async open(nativeFetch, offset, total) {
      const response = await this.timed(() => nativeFetch.call(window, this.url, {
        method:"GET", cache:"no-store", credentials:"same-origin", signal:this.stop.signal,
        headers:offset ? { Range:"bytes=" + offset + "-" } : {}
      }));
      if (!response.body || (response.status !== 200 && response.status !== 206))
        throw Error("HTTP " + response.status);
      const partial = response.status === 206;
      if (partial && response.headers.get("Content-Range") !== "bytes " + offset + "-" + (total-1) + "/" + total)
        throw Error("Неверный диапазон");
      const size = response.headers.get("Content-Length");
      if (size !== null && !response.headers.get("Content-Encoding") &&
          Number(size) !== total - (partial ? offset : 0)) throw Error("Неверный размер ответа");
      this.reader = response.body.getReader();
      this.left = null;
      // A static server is allowed to ignore Range. Drain the validated prefix without storing it.
      if (offset && !partial) await this.transfer(null, offset);
    }
    async transfer(dest, n) {
      let at = 0;
      while (at < n) {
        stopIf(this.signal);
        if (!this.left || !this.left.byteLength) {
          const item = await this.timed(() => this.reader.read());
          if (item.done) throw Error("Обрыв потока");
          this.left = item.value;
          stats.network += item.value.byteLength;
        }
        const take = Math.min(n-at, this.left.byteLength);
        if (dest) dest.set(this.left.subarray(0,take), at);
        this.left = this.left.subarray(take);
        at += take;
      }
    }
    close() {
      this.signal.removeEventListener("abort", this.abort);
      if (this.reader) this.reader.cancel().catch(() => {});
      this.stop.abort();
      this.left = null;
    }
  }

  async function* blocks(part, nativeFetch, signal) {
    let transfer = null;
    const url = new URL("Build/parts/" + part.id + ".bin", root).href;
    try {
      let offset = 0;
      for (const hash of part.blocks) {
        stopIf(signal);
        const n = Math.min(manifest.block, part.size - offset);
        let bytes = transfer ? null : await store.read(hash, n);
        if (bytes) stats.cached += n;
        else {
          bytes = new Uint8Array(n);
          for (let attempt=0; ; attempt++) {
            stopIf(signal);
            try {
              if (!transfer) {
                transfer = new Transfer(url, signal);
                stats.requests++;
                await transfer.open(nativeFetch, offset, part.size);
              }
              await transfer.transfer(bytes, n);
              if (!await check(bytes, hash)) { stats.invalid++; throw Error("Не совпала контрольная сумма"); }
              await store.put(hash, bytes);
              if (attempt) report("");
              break;
            } catch (e) {
              if (transfer) transfer.close();
              transfer = null;
              stopIf(signal);
              if (attempt + 1 >= maxAttempts) throw Error("Не удалось получить часть " + part.id.slice(0,8) + ". " + e.message);
              stats.retries++;
              report("Восстанавливаем загрузку · попытка " + (attempt + 1) + " из 3");
              await pause(600 * (1 << attempt), signal);
            }
          }
        }
        offset += n;
        if (offset === part.size && transfer) { transfer.close(); transfer = null; }
        stopIf(signal);
        yield bytes;
      }
      if (offset !== part.size) throw Error("Ошибка длины части");
    } finally { if (transfer) transfer.close(); }
  }

  // Only one next block may be prefetched. No concat, Response.clone or whole-file Blob.
  async function* ordered(file, nativeFetch, signal) {
    let current, upcoming;
    const start = part => {
      const iter = blocks(part, nativeFetch, signal);
      const first = iter.next();
      first.catch(() => {}); // observed below, including errors from prefetch
      return { iter, first };
    };
    try {
      current = start(file.parts[0]);
      for (let i=0; i<file.parts.length; i++) {
        const part = file.parts[i];
        let k = 0;
        for (let item = await current.first; !item.done; item = await current.iter.next()) {
          // Open the next request near the boundary. Memory is independent of part count.
          if (!upcoming && i+1<file.parts.length && part.blocks.length-k <= 2)
            upcoming = start(file.parts[i+1]);
          k++;
          yield item.value;
        }
        current = upcoming;
        upcoming = null;
      }
    } finally {
      if (current) await current.iter.return();
      if (upcoming) await upcoming.iter.return();
    }
  }

  function responseFor(url, file, nativeFetch, parent, requestSignal, fail) {
    const owner = new AbortController();
    const abort = () => owner.abort();
    const clean = () => {
      parent.removeEventListener("abort", abort);
      if (requestSignal) requestSignal.removeEventListener("abort", abort);
    };
    stopIf(parent);
    if (requestSignal) {
      stopIf(requestSignal);
      requestSignal.addEventListener("abort", abort, { once:true });
    }
    parent.addEventListener("abort", abort, { once:true });
    const data = ordered(file, nativeFetch, owner.signal);
    let count = 0;
    const stream = new ReadableStream({
      async pull(ctrl) {
        try {
          const item = await data.next();
          if (item.done) {
            if (count !== file.size) throw Error("Ошибка длины файла");
            clean(); ctrl.close(); return;
          }
          stopIf(owner.signal);
          count += item.value.byteLength;
          stats.delivered += item.value.byteLength;
          ctrl.enqueue(item.value);
        } catch (e) {
          clean(); abort(); ctrl.error(e);
          if (!parent.aborted && e.name !== "AbortError") fail(e);
        }
      },
      cancel() { clean(); abort(); return data.return(); }
    }, {highWaterMark:0});
    // A .unityweb file is still compressed at this point. Let Unity's fallback decode it.
    const response = new Response(stream, { status:200, headers:{
      "Content-Type":file.name.endsWith(".wasm") ? "application/wasm" : "application/octet-stream",
      "Content-Length":String(file.size), "Cache-Control":"no-store"
    }});
    try { Object.defineProperty(response, "url", {value:url}); } catch (_) {}
    return response;
  }

  let running = false;
  async function run(create, canvas, config, progress) {
    if (running) throw Error("Загрузчик уже запущен");
    running = true;
    const nativeFetch = window.fetch;
    const previous = config.cacheControl;
    const owner = new AbortController();
    let wrapped, policy, lastError;
    const fail = e => {
      if (lastError) return;
      lastError = e;
      console.error("[Яровск · Pages]", e);
      report("Загрузка прервана. Проверьте соединение и версию сборки.", true);
      owner.abort();
    };
    try {
      if (!window.isSecureContext || !window.crypto || !window.crypto.subtle ||
          !window.ReadableStream || !nativeFetch) throw Error("Откройте игру через HTTPS или localhost в актуальном браузере.");
      const targets = new Map();
      for (const file of manifest.files) {
        const key = /\.data(?:\.unityweb)?$/i.test(file.name) ? "dataUrl" : "codeUrl";
        const u = new URL(config[key], document.baseURI);
        if (u.origin !== root.origin || decodeURIComponent(u.pathname) !==
            decodeURIComponent(new URL("Build/",root).pathname) + file.name)
          throw Error("Конфигурация Unity не соответствует манифесту. " + file.name);
        targets.set(u.href, file);
      }
      const resolve = input => new URL(typeof input==="string" ? input : input.url || input.href, document.baseURI).href;
      policy = function (url) {
        if (targets.has(resolve(url))) return "no-store";
        if (typeof previous === "function") return previous.call(this, url);
        return /\.(data|bundle)(\.|$|[?#])/i.test(url) ? "must-revalidate" : "no-store";
      };
      wrapped = function (input, init) {
        let href;
        try { href = resolve(input); } catch (_) { return nativeFetch.call(window, input, init); }
        const file = targets.get(href);
        const method = (init && init.method) || input.method || "GET";
        if (!file || method.toUpperCase() !== "GET") return nativeFetch.call(window, input, init);
        return Promise.resolve().then(() => responseFor(href, file, nativeFetch, owner.signal,
          (init && init.signal) || input.signal, fail));
      };
      await store.open();
      config.cacheControl = policy;
      window.fetch = wrapped;
      const result = await create(canvas, config, progress);
      if (lastError) throw lastError;
      if (!stats.delivered) throw Error("Unity не запросила поток данных. Проверьте совместимость шаблона.");
      report("");
      console.info("[Яровск · Pages] Игра загружена", { ...stats });
      store.prune().catch(() => {});
      return result;
    } catch (e) {
      fail(e);
      throw lastError || e;
    } finally {
      owner.abort();
      if (window.fetch === wrapped) window.fetch = nativeFetch;
      if (config.cacheControl === policy) {
        if (previous === undefined) delete config.cacheControl;
        else config.cacheControl = previous;
      }
      running = false;
    }
  }
  window.YarovskPages = Object.freeze({ run, stats:() => ({ ...stats }) });
})(/*YR_MANIFEST*/{"version":1,"block":2000000,"files":[{"name":"afbd5b5c1bea4fb02c7a1e6c7a7ddc1d.data.unityweb","size":124988750,"parts":[{"id":"cac166e9685220cb7fa2b2c32df5bf91a76d417d728827f2367ea53abfcf15af","size":32000000,"blocks":["4508ff0e0a73b4a3b318f9925703399c282f9a3488c88f004124b64c63887b62","31e5f95a325729702946e30d1ef4c3bccc4592fcad0cc60217996475807317a3","1c50d6519bad64e17bd77c39e15d1a4f8197cc7bc5b4eb1dae93e616a172c354","8b8c09e0b65f9331435acce0ffb0f0a347fc8752a6f38ef91ea9afe9f0a48eb0","68ae3f5a422fd71d592fa373d1df16691c9b7ced031c3ca403978dc7c8ea62b5","23fb2a4874f0999d0f8b091a2f86178eca82bb837689949d00645b1e21474133","fbb8be36ea9964065ea223b4e0bb688cc1034c5c79fb03e8b3b983417730bbfa","b079da6cbc4ce066eddba0fa45bc115c6b08fcb1af6f32c67a1b2b22ebffe1c7","d963c7f486a52119b364fc1a7038e4e949e0bbac5f6aac8e402d1d3fdcfe2519","56b30c33fd26dbc25be28923017cfb1597f9995b6e6bafb60847c5739f828749","e9b9284543574513185edf807c700d2935a4ee384a7535a3a2297b741626e73b","295a0d8b52e84ec3797810df625c6b24242b1a8b4168ab4e1c017ec63aca7227","f5385e899fca114507dbe7d0fee8dde979834278e37a98085425e75963cc6cf2","aa2236f1c640f596afe1c9f0ac5e2d616a4158719691928bbd1510d69bafbe25","f40b47b31865c976c857d329431c6cd2d6c437a1b65d1ff8b9d6bebeb8b46a96","3c454ce1c48b25a747d839dc17b63d75d65f8e344a7c03bcde84e1755a388f9c"]},{"id":"37084daf7fb07739788649804c32c6aed5f700aa90f376b29a6f96a6ef9924cd","size":32000000,"blocks":["8ac28ce4f2b25f565a6f2200d89add0a9c3ff0a58813357d27c743e6ff236f4b","f4debd32986dfe3019596899c7ab27c882bc5f374f0de06ba773f5b132b79fd7","4c26eb7f7aaef954c496b5be37d611891131780746692a43d325f565c76dd192","ddce5473ee6375df376f14624b59aa2696191d271de2de5467beed51bd734881","3f8d9d70b61a66bc8c8f4f1c67c1d228203968cda97b259effb1680103de977c","143e7788aae87f4d035d5e2edee913961d0f3c2dafa809fcbd0a9563223f512e","fecd411940ab2d58f90c98d2ddf84cec4acc6b0b09ffd55472c5fac26a46b986","d962fac0338bfa7bad1564b3edd8da11c1410a37ddc8d422e49883de539957ee","f2c41b423e2872ed8111d38850d923bb50d7adabde82f55e2844abfb4c03d276","b4dfcfd6ff657fa11bbb69f6d313c872c3b1818e21c7a88b9f388cbd950b100a","f43128f93da810682476a2cde48a8ba6e1d954d4fba9977d69f9ef50f769ceb4","da53bcd2347809685fb7cc80c8094e06b3e565667a893568a25499231a444706","58cdf867eeadca9b4982fa52325d7d46d1d0ee1f56b75cb80c7488b5edda1049","0f174f2722a28ea53ab7c888ca82b43ce90d51dcc8abee47b1022118357507fb","c3508983e49a74fe1ff69bf8aaed90dc447143ddbda8a7e8651d20aa3f89391c","cc735d4d9e02312561077341b72768f5ed44034c792dfde36072c211ccfc598d"]},{"id":"895afc4a2c54261ace2bf2a5a2c6ea935bea3cb58f76aa57309a0dc513ef154f","size":32000000,"blocks":["a25044b5332ea3644d58bffb6a162a37bfd9325a40eae5941c8d82a03caca9e5","738414d97ce69880c10776396eb257a7258d991089e7321445dba3a2aa07b8a8","114fc46280c36f5e509b13c54375ec18febb4f3f5e94618c245f5562d8c88f83","a3a2d3a8e2c3778812b3c77a42af1e3153d9fc74d8846041361e68cc06cafd08","85981852f5b030ecbbba8e95ca7271c063f9d8c721a39fdc464b6e77b9f3b3c6","8b242713ce6ee1109707111dd81cee83bda13684592b746c1ff921e245113760","d8db66f76a9e2fab21156c2cac9e3b8a56704b91eaa7ac898ff04b4f47a53867","e2de63edcb7abd1de0a82806f41b9e0bb8a1684611cc97bb481ab89c0480d412","3948dae913fbf214ef9799b2fb0876d849b6838f1eb3fd2673dc48b977fbecd8","49bb44601a51a98c18490392d8db9514217af2c80973c9043b2272f92d38a3ae","dda6bbafc636bc3e26fde97ad86905e837bfc7a845c6c302217a78da379e7c01","ace32b163b9a7fafab4aecba4cf77866ee9d2e76d187aa4bb354600924e8840d","0d1f4139cf582148271c37a92a6c113392acb37de0085cc9cb92160d1659843d","aa905d1e029133bf58c5d70d6752c3bf119376922a6af5ee1fcfda1783075e8c","e5428d53549e28c4bdfa6cdd9c35eb9a40df28505509de3f75dd50e8454df5ff","7442c9e5565ea30496fe89f4a8bcb46fbd08fc28d4531c33b8765d981f51d869"]},{"id":"04fee538c176817da7a428d7ab0421719429cd442206a2ebafe53b0efee2e39d","size":28988750,"blocks":["5f6cea780367665b9d4c42a6eb92567ca92ede011dbae4c2d15cd4c8fef2790a","abb02f839683976700b9d81f1629ca431d904dd85dfa72f0276b10f6c64456a7","ed9804739ac6428ea5fe53538ba58a6ab11bed5d910bdaac4a492f89ae95cc7d","28e4794ea455e3ddd18c05e0e6a4ad2949d4d89c1c79d0f779d5d32475f0526f","fdcbd0f5406a36e54efe5089d762ef6955ade56a78142f09a3b7e93d1f3d10f6","063437f7ffdfcdd01ee19936147a71b2775628d34334506d2139dc3554f022a1","348e15ee18bdafcc523a794c42f9f01985ecdca1906e6831452d5fba4860b60b","cd6e10a06d39ac268b1fc75f967e6d47139d6f5c59032e7a35d3401c7303e7a1","c0a6e02bc772efbea60e3d367894a2915e73eb6d60bef7921c6a5a6eee8ad263","d1ca4ac64189a55c699c822a063a1b3f65837215e7fa3f06dec690cfcb675895","de11093a95fc62950c156250430dace9c0f2a3bc521cfe920a57e8cb70da8f63","802dd17a18b89ecf63a29da35afd4edb35ac2a22ea3b4299cf2437d68908fabc","f5cc8032f1e4b28ab875ed6d3d96e067ef06e3de3611ee03252c254643bb0b75","5780c209dd2adb1882d126a2fb4c463aac48affad49fd008f2c9431db7961239","1736594b7c9cff6868201e12d4931e76d687648ec07799ff39ef0321dbfd4dec"]}]}]}/*YR_END*/);
