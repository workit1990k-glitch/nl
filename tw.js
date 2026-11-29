(async function() {
    'use strict';

    const CONFIG = {
        bookUrl: null,
        requestDelay: 1000,
        zipName: null,
    };

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    const fetchDoc = async (url) => {
        const resp = await fetch(url, { credentials: 'same-origin' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
        return new DOMParser().parseFromString(await resp.text(), 'text/html');
    };

    const fetchBlob = async (url) => {
        const resp = await fetch(url, { credentials: 'same-origin' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
        return resp.blob();
    };

    const extractChapterText = (container) => {
        if (!container) return '';
        const clone = container.cloneNode(true);
        clone.querySelectorAll('script, style, ins, iframe').forEach(el => el.remove());
        clone.querySelectorAll('br').forEach(br => br.replaceWith('\n'));

        let text = clone.textContent || '';

        text = text
            .replace(/\uFEFF/g, '')
            .replace(/[\u2500-\u257F]/g, '')
            .replace(/[◦•●◉✿➅➈丂н𝔲xĆ𝐨м✿◉●•◦]/g, '')
            .replace(/M\.LaiYexs\.COM/gi, '')
            .replace(/M\.LaiYes\.COM/gi, '')
            .replace(/𝕥𝕨𝕜𝕒𝕟\.𝕔𝕠𝕞/gi, '')
            .replace(/twkan\.com/gi, '')
            .replace(/本書由[\s\S]{0,60}?全網首發/gi, '')
            .replace(/本书由[\s\S]{0,60}?全网首发/gi, '')
            .replace(/[\uD800-\uDFFF]{2,}/g, '')
            .replace(/&emsp;|&ensp;|&nbsp;/g, ' ')
            .replace(/\u00A0/g, ' ')
            .replace(/\u2002|\u2003|\u2009|\u200A|\u200B/g, ' ');

        text = text
            .split('\n')
            .map(line => line.replace(/[ \t]+/g, ' ').trim())
            .filter(line => line.length > 0 && !/^[.\s·．]+$/.test(line))
            .join('\n');

        return text.trim();
    };

    const cleanInline = (str) => (str || '').replace(/\uFEFF/g, '').replace(/\s+/g, ' ').trim();
    const sanitizeFilename = (name) => name.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();

    // ====== UI ======
    const box = document.createElement('div');
    box.id = 'novel-downloader-ui';
    box.style.cssText = `position:fixed;top:20px;right:20px;z-index:99999;background:#1e1e2e;color:#cdd6f4;padding:16px 20px;border-radius:12px;font-family:system-ui,sans-serif;font-size:13px;box-shadow:0 8px 32px rgba(0,0,0,0.5);width:360px;max-height:80vh;overflow-y:auto;border:1px solid #45475a;`;
    box.innerHTML = `
        <style>
            #novel-downloader-ui h3{margin:0 0 10px;font-size:15px;color:#89b4fa}
            #novel-downloader-ui label{display:block;margin:6px 0 2px;color:#a6adc8}
            #novel-downloader-ui input[type="number"]{width:100%;padding:4px 8px;background:#313244;border:1px solid #45475a;border-radius:6px;color:#cdd6f4;font-size:13px;box-sizing:border-box}
            #novel-downloader-ui button{margin-top:10px;padding:8px 16px;background:#89b4fa;color:#1e1e2e;border:none;border-radius:6px;font-weight:600;cursor:pointer;font-size:13px;width:100%}
            #novel-downloader-ui button:hover{background:#b4befe}
            #novel-downloader-ui button:disabled{background:#585b70;cursor:not-allowed}
            #novel-downloader-ui .status{margin-top:10px;padding:8px;background:#313244;border-radius:6px;font-size:12px;line-height:1.5;max-height:200px;overflow-y:auto;white-space:pre-wrap;font-family:monospace}
            #novel-downloader-ui .progress-bar{height:4px;background:#45475a;border-radius:2px;margin-top:6px;overflow:hidden}
            #novel-downloader-ui .progress-bar-inner{height:100%;background:#a6e3a1;width:0%;transition:width 0.2s}
        </style>
        <h3>📖 Novel Downloader</h3>
        <label>Start chapter (1 = first):</label>
        <input type="number" id="nd-start" min="1" placeholder="1">
        <label>End chapter (blank = all):</label>
        <input type="number" id="nd-end" min="1" placeholder="all">
        <button id="nd-go">⬇️ Start Download</button>
        <div class="status" id="nd-status">Ready.</div>
        <div class="progress-bar"><div class="progress-bar-inner" id="nd-progress"></div></div>
    `;
    document.body.appendChild(box);

    const statusEl = box.querySelector('#nd-status');
    const progressEl = box.querySelector('#nd-progress');
    const goBtn = box.querySelector('#nd-go');

    const log = (msg) => { console.log('[NovelDL]', msg); statusEl.textContent = msg; };
    const appendLog = (msg) => { console.log('[NovelDL]', msg); statusEl.textContent += '\n' + msg; statusEl.scrollTop = statusEl.scrollHeight; };
    const setProgress = (pct) => { progressEl.style.width = pct + '%'; };

    // ====== ZIP (store-only) ======
    const crc32Table = (() => {
        const t = new Uint32Array(256);
        for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[i] = c; }
        return t;
    })();
    const crc32 = (data) => { let c = 0xFFFFFFFF; for (let i = 0; i < data.length; i++) c = crc32Table[(c ^ data[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

    const createZip = async (files) => {
        const enc = new TextEncoder();
        const localParts = [], centralParts = [];
        let offset = 0;
        const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1;
        for (const file of files) {
            const nameBytes = enc.encode(file.name);
            const data = file.data, crc = crc32(data), size = data.length;

            const lh = new Uint8Array(30 + nameBytes.length);
            const lv = new DataView(lh.buffer);
            lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0, true); lv.setUint16(8, 0, true);
            lv.setUint16(10, DOS_TIME, true); lv.setUint16(12, DOS_DATE, true);
            lv.setUint32(14, crc, true); lv.setUint32(18, size, true); lv.setUint32(22, size, true);
            lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true);
            lh.set(nameBytes, 30);
            localParts.push(lh, data);

            const ch = new Uint8Array(46 + nameBytes.length);
            const cv = new DataView(ch.buffer);
            cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
            cv.setUint16(8, 0, true); cv.setUint16(10, 0, true); cv.setUint16(12, DOS_TIME, true); cv.setUint16(14, DOS_DATE, true);
            cv.setUint32(16, crc, true); cv.setUint32(20, size, true); cv.setUint32(24, size, true);
            cv.setUint16(28, nameBytes.length, true); cv.setUint16(30, 0, true);
            cv.setUint16(32, 0, true); cv.setUint16(34, 0, true); cv.setUint16(36, 0, true); cv.setUint32(38, 0, true); cv.setUint32(42, offset, true);
            ch.set(nameBytes, 46);
            centralParts.push(ch);
            offset += lh.length + data.length;
        }
        const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
        const end = new Uint8Array(22);
        const ev = new DataView(end.buffer);
        ev.setUint32(0, 0x06054b50, true); ev.setUint16(4, 0, true); ev.setUint16(6, 0, true);
        ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
        ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true); ev.setUint16(20, 0, true);
        const parts = [...localParts, ...centralParts, end];
        const total = parts.reduce((s, p) => s + p.length, 0);
        const out = new Uint8Array(total);
        let pos = 0;
        for (const p of parts) { out.set(p, pos); pos += p.length; }
        return new Blob([out], { type: 'application/zip' });
    };

    // ====== FIX A: call LoadMore() exactly ONCE, then wait for DOM to stabilize ======
    const expandLiveToc = async () => {
        const btn = document.querySelector('#loadmore');
        if (!btn) {
            appendLog('ℹ️ No #loadmore button — TOC already expanded.');
            return;
        }

        const before = document.querySelectorAll('#allchapter ul li a').length;
        log(`🔄 Clicking LoadMore() once (currently ${before} chapters)...`);

        // Call once — use the page's own function if available, else click the button
        if (typeof window.LoadMore === 'function') {
            try { window.LoadMore(); } catch (e) { btn.click(); }
        } else {
            btn.click();
        }

        // Wait until chapter count stops changing for a couple of polls (or timeout)
        let last = before;
        let stablePolls = 0;
        const start = Date.now();
        const MAX_WAIT = 60000;   // 60s hard ceiling
        while (Date.now() - start < MAX_WAIT) {
            await sleep(500);
            const now = document.querySelectorAll('#allchapter ul li a').length;
            if (now !== last) {
                last = now;
                stablePolls = 0;
                log(`🔄 Expanding: ${now} chapters...`);
            } else {
                stablePolls++;
                if (stablePolls >= 6) break;   // 3s of no change → assume done
            }
        }
        appendLog(`✅ TOC expanded: ${before} → ${last} chapters.`);
    };

    // ====== MAIN ======
    const run = async () => {
        goBtn.disabled = true;
        statusEl.textContent = 'Starting...';
        setProgress(0);

        try {
            // 1. Determine book URL (handles /book/<id>.html, /book/<id>/index.html, /txt/<id>/...)
            let bookUrl = CONFIG.bookUrl;
            if (!bookUrl) {
                const navLink = document.querySelector('div.booknav2 a[href*="/book/"]');
                if (navLink) bookUrl = navLink.href;
            }
            if (!bookUrl) {
                let m = location.href.match(/\/book\/(\d+)\.html/);
                if (!m) m = location.href.match(/\/book\/(\d+)\/index\.html/);
                if (!m) m = location.href.match(/\/txt\/(\d+)\//);
                if (m) bookUrl = `https://twkan.com/book/${m[1]}.html`;
            }
            if (!bookUrl) throw new Error('Could not determine book URL. Navigate to a book page first.');
            log(`📚 ${bookUrl}`);

            // 2. ALWAYS fetch the book page for metadata (works from TOC page too)
            const bookDoc = await fetchDoc(bookUrl);
            await sleep(CONFIG.requestDelay);

            // 3. Metadata
            let title = 'Unknown', author = 'Unknown', authorUrl = null,
                category = 'Unknown', coverUrl = null, description = '',
                wordCount = '', chapterCount = 0;

            const booknav = bookDoc.querySelector('.booknav2');
            if (booknav) {
                const titleEl = booknav.querySelector('h1 a');
                if (titleEl) title = cleanInline(titleEl.textContent);

                const authorEl = booknav.querySelector('p a[href*="/author/"]');
                if (authorEl) { author = cleanInline(authorEl.textContent); authorUrl = authorEl.href; }

                const categoryEl = booknav.querySelector('p a[href*="/novels/class/"]');
                if (categoryEl) category = cleanInline(categoryEl.textContent);

                const coverImg = bookDoc.querySelector('.bookimg2 .bookcover img');
                if (coverImg) coverUrl = coverImg.getAttribute('data-src') || coverImg.src;

                const tabInfo = bookDoc.querySelector('#tab_info');
                if (tabInfo) {
                    tabInfo.querySelectorAll('.infolist li').forEach(li => {
                        const span = li.querySelector('span');
                        const label = span ? span.textContent.trim() : '';
                        const val = cleanInline(li.textContent.replace(label, ''));
                        if (label.includes('字')) wordCount = val;
                        if (label.includes('章')) {
                            const m = val.match(/([\d,]+)/);
                            if (m) chapterCount = parseInt(m[1].replace(/,/g, ''), 10);
                        }
                    });
                    const navtxt = tabInfo.querySelector('.navtxt p');
                    if (navtxt) description = cleanInline(navtxt.textContent);
                }
            }

            log(`📖 ${title} | ✍️ ${author} | 📂 ${category}\n📊 ${wordCount} | 📑 ${chapterCount} chapters`);

            // 4. Author page — other works
            let otherWorks = [];
            if (authorUrl) {
                try {
                    const authorDoc = await fetchDoc(authorUrl);
                    await sleep(CONFIG.requestDelay);
                    const workItems = authorDoc.querySelectorAll('#article_list_content li');
                    const seen = new Set();
                    workItems.forEach(li => {
                        let h3a = null;
                        for (const link of li.querySelectorAll('a[href*="/book/"]')) {
                            if (link.closest('.newnav')) { h3a = link; break; }
                        }
                        if (!h3a) return;
                        const href = h3a.href;
                        if (seen.has(href)) return;
                        seen.add(href);

                        let workTitle = cleanInline(h3a.textContent);
                        if (!workTitle) {
                            const img = li.querySelector('.imgbox img');
                            workTitle = img ? cleanInline(img.getAttribute('alt')) : '';
                        }
                        const descEl = li.querySelector('ol.ellipsis_2');
                        const workDescription = descEl ? cleanInline(descEl.textContent) : '';

                        const img = li.querySelector('img');
                        let workCover = '';
                        if (img) {
                            const dataSrc = img.getAttribute('data-src');
                            const src = img.getAttribute('src');
                            if (dataSrc && !dataSrc.includes('nocover')) workCover = dataSrc;
                            else if (src && !src.includes('nocover')) workCover = src;
                        }
                        otherWorks.push({ title: workTitle, url: href, description: workDescription, cover: workCover });
                    });
                    log(`📚 Found ${otherWorks.length} other works.`);
                } catch (e) {
                    appendLog(`⚠️ Author page: ${e.message}`);
                }
            }

            // 5. TOC — prefer live page (so the single LoadMore() expansion is captured)
            const onTocPage = /\/book\/\d+\/index\.html/.test(location.href);

            let chapterSource;
            if (onTocPage) {
                log('📑 Using live TOC page. Expanding with one LoadMore() call...');
                await expandLiveToc();
                chapterSource = document;
            } else {
                let tocUrl = null;
                const moreBtn = bookDoc.querySelector('a.more-btn[href*="/index.html"]');
                if (moreBtn) tocUrl = moreBtn.href;
                if (!tocUrl) {
                    const m = bookUrl.match(/\/book\/(\d+)\.html/);
                    if (m) tocUrl = `https://twkan.com/book/${m[1]}/index.html`;
                }
                if (!tocUrl) throw new Error('Could not determine TOC URL.');
                log(`📑 ${tocUrl}`);
                chapterSource = await fetchDoc(tocUrl);
                await sleep(CONFIG.requestDelay);
            }

            let chapterEls = chapterSource.querySelectorAll('#allchapter ul li a');
            if (chapterEls.length === 0)
                chapterEls = chapterSource.querySelectorAll('#allchapter ul li a, .chapterlist li a');

            const allChapters = [];
            chapterEls.forEach(a => {
                const href = a.href;
                if (!href || !href.includes('/txt/')) return;
                const li = a.closest('li');
                const num = li?.getAttribute('data-num') || String(allChapters.length + 1);
                allChapters.push({
                    num: parseInt(num, 10),
                    title: cleanInline(a.textContent),
                    url: href,
                });
            });

            if (allChapters.length === 0) throw new Error('No chapters found.');
            allChapters.sort((a, b) => a.num - b.num);
            log(`📚 ${allChapters.length} chapters.`);

            // 6. Range
            let startIdx = 0, endIdx = allChapters.length - 1;
            const s = parseInt(box.querySelector('#nd-start').value, 10);
            const e = parseInt(box.querySelector('#nd-end').value, 10);
            if (!isNaN(s) && s >= 1) startIdx = Math.min(s - 1, allChapters.length - 1);
            if (!isNaN(e) && e >= 1) endIdx = Math.min(e - 1, allChapters.length - 1);
            if (startIdx > endIdx) [startIdx, endIdx] = [endIdx, startIdx];

            const chaptersToFetch = allChapters.slice(startIdx, endIdx + 1);
            log(`📥 ${chaptersToFetch[0].num}–${chaptersToFetch[chaptersToFetch.length - 1].num} (${chaptersToFetch.length})`);

            // 7. Fetch chapters + media
            const chapterData = [];
            const mediaFiles = [];

            const downloadCover = async (url, filename) => {
                if (!url) return null;
                try {
                    const blob = await fetchBlob(url);
                    const ext = url.split('.').pop().split('?')[0] || 'jpg';
                    const name = `media/${filename}.${ext}`;
                    mediaFiles.push({ name, data: new Uint8Array(await blob.arrayBuffer()) });
                    return name;
                } catch (err) {
                    appendLog(`⚠️ ${filename}: ${err.message}`);
                    return null;
                }
            };

            const mainCoverPath = coverUrl ? await downloadCover(coverUrl, 'cover') : null;

            let idx = 0;
            for (const w of otherWorks) {
                if (w.cover) {
                    idx++;
                    w.cover = await downloadCover(w.cover, `cover_${idx}`);
                } else {
                    w.cover = null;
                }
            }

            // 8. Chapters
            for (let i = 0; i < chaptersToFetch.length; i++) {
                const ch = chaptersToFetch[i];
                setProgress(((i + 1) / chaptersToFetch.length) * 100);
                log(`📄 [${i + 1}/${chaptersToFetch.length}] Ch.${ch.num}: ${ch.title}`);

                try {
                    const chDoc = await fetchDoc(ch.url);
                    await sleep(CONFIG.requestDelay);
                    const h1 = chDoc.querySelector('.txtnav h1');
                    const chTitle = h1 ? cleanInline(h1.textContent) : ch.title;
                    const content = extractChapterText(chDoc.querySelector('#txtcontent0'));
                    chapterData.push({ num: ch.num, title: chTitle, url: ch.url, content });
                    appendLog(`✅ Ch.${ch.num} (${content.length} chars)`);
                } catch (err) {
                    appendLog(`❌ Ch.${ch.num}: ${err.message}`);
                    chapterData.push({ num: ch.num, title: ch.title, url: ch.url, content: '', error: err.message });
                }
            }

            setProgress(100);

            // 9. JSON
            const novelJson = {
                novel: {
                    title,
                    author,
                    category,
                    wordCount,
                    chapterCount,
                    description,
                    cover: mainCoverPath,
                    sourceUrl: bookUrl
                },
                otherWorks,
                chapters: chapterData
            };

            const jsonBytes = new TextEncoder().encode(JSON.stringify(novelJson, null, 2));
            mediaFiles.push({ name: 'novel.json', data: jsonBytes });

            // 10. ZIP
            log('📦 Creating ZIP...');
            const zipBlob = await createZip(mediaFiles);
            const zipName = CONFIG.zipName || sanitizeFilename(title) + '.zip';
            const a = document.createElement('a');
            a.href = URL.createObjectURL(zipBlob);
            a.download = zipName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
            log(`✅ Done: "${zipName}"`);
        } catch (err) {
            console.error('[NovelDL]', err);
            appendLog(`❌ ${err.message}`);
        } finally {
            goBtn.disabled = false;
        }
    };

    goBtn.addEventListener('click', run);
    console.log('[NovelDL] UI injected.');
})();
