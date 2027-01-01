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
})(/*YR_MANIFEST*/{"version":1,"block":2000000,"files":[{"name":"884f905e1acf86b29893d6dd72fdb8af.data.unityweb","size":125492123,"parts":[{"id":"6cdbd343331e2f463c72c439cb7b2d85afa430db5a53e85c591a2109cbb58f78","size":32000000,"blocks":["516003598435bfea495f23db3ab9f4737dd3613f06b387f933b76498c3bbf5b7","b40ef709a7a6156aab2c4d5a66eaab1e14b61ddf6950dd51a977e817b73b16b2","c8cb1c5ad2013fb4814faf3146fcb599c4f0aa28e453c6f82c52c100ca7411a5","b91833558615d68a6456d506c64ed0a2da9be8223b23848aa0555fa1dd6029d9","2c9d7e0e593d259f8b65916676cbde6ad2d8337a26f7dd78a923de18fa7f5f40","6e60550dc08e9600a85048818a1113ccf7777b79e559e6debd114e3d401d95b8","f57fb8b7088216441ecfb9983c38262b1f62b946f10f94daf93af89ca041a715","feda0677646a9bac220538637acbf07e5c96624a5df98c3ac4a4fff1b1fc007e","0a160d1f5422b428d82987982afba13cd66d84942cf15b5d46ffed8c743b97c4","926ea6e8e551e92d8843ce346066f4b84008b87255229dab93fd81c3d68cf73d","3996ae09c9d18b83e43c8f010cffd2db2c9ea72a3acd187273453c251c950dfe","4af8138e4bbaa52a7d76f885f53bde54fa5304d0c5b6394d49146cb01ce7a375","5985fe8f23b40c49945aea7f7c3ebdd89bb4ee90322c46e7100bcf97d69e4f67","3e8bdc064a9608dd0a1632eb82e70ae10768c8bff738240944fc26899e2b3d34","56bc80548ccf2094616b6e4ae5cc790cc536e12d755031a9189045295a300643","50d52170d95114364e5959e28c1515b1bfc40bc7898708dee64522970201d05d"]},{"id":"374c4413b7047005879dabb71bdca614c7e4b50619192ce11ac2d437666a871e","size":32000000,"blocks":["fda4321d70c71a586a945b91808c8e56efb13e5f08e60f22f3dd98977b79b5a9","364e3a33b75e15edb52b71b19268d2caac7c7d0bb5f218e0cbfc87ddb413cb3e","bf1889e7dbcaf9ad0b0ec55651bf161abccc1dcc61813c7536c9470588cdc1df","d7fd029c336bb2d991346f30c80979968a18cc081e0eefe19914d6a8abcfa858","bd13ea693e87ea95617d2a3a4aeff3569d37d1c44f085d8f4a4985b1a507b585","206ad62f19c48d2bd1c2b79ce03cbced75692a6624e4613e1f2e9310c5ceb613","afa534829c5ca788b2c4fd2fade2d9e6350e462b255e65152930c4a657e13d9d","5d438f92ecb522b9cd5e36e7261705ccff1a02b0747e402de6482ed8832b30d9","c189389cc50e134211646ed603b75601bb0396222fac538f41f2295cb50b37a9","7ec28e94122dc2bcc2e2ce5fac8fb73e7a64309981cf8ed505b3f1e0550a9117","beadbc7fc08f0d8108c9b2685bbbc1e962d7a000455b7075083883f568c40d38","fc034f7ee34282a423ac9abcc8fef774901a1fb251af2c5a5944f7e6bd727439","fd80e1cf6c8d4503d9f2bc0c24ff41348b4d8e8bbef6b72f7b8da95ba12789ce","609447b9ad41bc2ada873780790bd80ea9acc51e7a78771a340946190774e0f4","34cc49d3718c2f7e90b6d517248268be9356b1877e7f6cbfa367263f2d85b4ab","75f0b50b28f6ff0fd60b42fd9794786bcf90073c39330776cd4d99bf8a0dc5a2"]},{"id":"2f331b9b8cb3f89aa95ab2f89c37d38e7b260fcd0d409be04117ded3e34400c9","size":32000000,"blocks":["aaf3e02603c4a6660352331865c40bc2ae5d1f4dc7babc12a4bfba2b93d0143d","e57e3e5ef7221780c63342b8671fa65dbd23dcafd09278f5c939b7a47c2a1019","424f976e6c53a08e21f538a89c25ef5e03d9965038960993f2f66df958a308d8","f9d7928587b8713ec8ce5b451cdbdd1ebe65d039492b17d1a061d16aeb79aafd","690d9f795590eaadd9aedd7b6b5f4976d94f27f1fc5ae2e2da0a0f3e70736981","0c94b62228c9824d5fd498b7ebbeb435eaf9ae5defb28152745666f4c714ac84","f9aeaabddac1361b5d2cded95d240cc1d0d51e66ded0d80711e628aa2c347291","20b7474153eda3ada93224f71044b53ed49d53bec5e0fb8bb742d2ec92e655d4","39a909e2b21301e5be163557b1443e8eea3ee94d1dd04df0fcf005d7e2479952","2d121060c655cf6eda4f3fe1095b7088f24d266497b681b7b24b397c53b7862d","12a0b870f5f2da532c97b0061982c16ee92cdf8268bfae6c665b01bb4504376d","0d90b60494e1d3b7cf88cdd43bfdb7c6233fef062e30b9ccb088f03348419f36","1e4ea56995ce390a5b2767d2c61014026fb9cdbddde8881aaf3d2accb1f0209d","946b306d09a813f4794573dec54ecc34f32cbbdc30d539db7662837a858a31e3","c38bd3516854f2c337baecd3d29e8787435734c57d3cc00d8960dd10a72229f0","9e635bc56a2d6a04bd6059ca01ad3038f0c0c8e84ae1b3f18c348ce326a84779"]},{"id":"7929ca2d23e613da4bc52ef0c7a42b6a147ee55f998807c0216776d5271652c7","size":29492123,"blocks":["97e12c307b2ff7e21371c7003230be88e9c5742a8bdae39f589cf2bb58c41e80","456328a6e220420770ad9ed3d3c81ec9a4b34e1fd78cefb3ceec7f5d1476888d","3f8b30641986b612228629a088cc84cfbaec91d92a238355644b2f865e62f688","e0cef0b50716201c3fc9b52931aaca6ad011ad6c8bab20dfddac2f2bb4edff6c","0466fd6cbd310bf68b16af24bc68245cab7d533d87168710748f821647ff5e66","639275af5d30e49bd56430d9815f0340e360b7fb6685aa4022b8c3f99bae659a","6fb1309b1ffa2379a01bc5ad3e9ed15e74547bcf3264b18bf2af146790dcadc6","b0a16938c6fe3e25dbfb39f9f0dfaace19bf38bfd763c0d0e0aa89b4d07c8f93","d1fbca4b3b038178c660ded0ea7de7b071480b26d7dce8de0d226a2a69091352","a9a138b96cf4b5ef5774e81c9fa8239b1c75cd60f20a1db1d2b671af019da7de","17b2ef486e03db4a054898208f9d8d5fbf4399f1dcbc6aa334822ba552005daf","fdcb036e022a7940f65d783c0c398bd1b893cac8ea15532bcc2c8394d5e82980","6c2909627502b1dd01e6da8a95335cf63915b5db998fe17a71f035e50ee5c0b3","e4e99b9d8287de4e5f0645a87e2e810aa031acfcc3789757f1327a1d6b323f6f","ad0d9467fef6bc5514be2407b0a5189259030556a83d50043a81fab2c2602994"]}]}]}/*YR_END*/);
