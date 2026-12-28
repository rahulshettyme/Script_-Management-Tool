// =============================================================================
// Action and Feedback Configuration — backend routes (admin-only operation).
//
// Ported from the reference Health Actions admin server (PLAN-TYPES-AND-CROP-VARIETIES-REFERENCE.md,
// section 18). The browser never calls Cropin farm / gallery / storage hosts directly: it calls this
// server, which forwards the user's own token to the tenant's zone. No token and no data are stored.
//
//   GET  /api/operations/action-feedback-config/zone/:env/:tenant      zone lookup (appHost)
//   GET  /api/operations/action-feedback-config/tenants/:env           tenant list (QA only, optional)
//   ANY  /api/operations/action-feedback-config/proxy/:env/:tenant/*   -> <appHost>/services/farm/*
//   ANY  /api/operations/action-feedback-config/gallery/:env/:tenant/* -> <appHost>/services/gallery/*
//   PUT  /api/operations/action-feedback-config/upload?url=<signed>    -> GCS / S3 signed upload
//   POST /api/operations/action-feedback-config/xlsx-build             build the bulk template
//   POST /api/operations/action-feedback-config/xlsx                   read an uploaded .xlsx
//
// Only the farm / gallery paths in the allowlist below are forwarded, and destructive calls are
// checked to be Health Action data first, so this operation can never touch normal plans/plan types.
// Nothing here is shared with script execution or with any other operation.
// =============================================================================

const https = require('https');
const zlib = require('zlib');

const BASE = '/api/operations/action-feedback-config';

// Per environment: zoneLookup = the web app's multizone lookup (GET <zoneLookup>/<tenant>),
// fallback = used only when the lookup is unreachable or answers nothing usable.
const ENVIRONMENTS = {
    qa: {
        label: 'QA',
        zoneLookup: 'https://intl-v2.cropin.co.in',
        tenantsApi: 'https://au-v2.cropin.co.in/meta/api/tenants/search?size=500',
        fallback: { appHost: 'https://au-v2.cropin.co.in', keyCloakHost: 'https://v2sso-gcp.cropin.co.in' }
    },
    uat: {
        label: 'UAT',
        zoneLookup: 'https://intl-v2uat.cropin.co.in',
        tenantsApi: null,
        fallback: { appHost: 'https://au-v2uat-gcp.cropin.co.in', keyCloakHost: 'https://v2sso-uat-gcp.cropin.co.in' }
    },
    prod: {
        label: 'PROD',
        zoneLookup: 'https://intl-cloud.cropin.in',
        tenantsApi: null,
        fallback: { appHost: 'https://cloud.cropin.in', keyCloakHost: 'https://sso.sg.cropin.in' }
    }
};

// Farm services APIs the page may call (relative to <appHost>/services/farm/), with allowed methods
const ALLOWED_FARM_PATHS = [
    { re: /^api\/plan-types(\?|$)/, methods: ['GET', 'POST'] },              // list, create
    { re: /^api\/plans(\?|$)/, methods: ['POST'] },                          // create an action
    { re: /^api\/crops\/details\/filter(\?|$)/, methods: ['POST'] },         // crops with their varieties
    { re: /^api\/health-actions\/varieties\/\d+$/, methods: ['GET'] },       // variety matrix
    { re: /^api\/health-actions\/varieties\/\d+\/crop-stages$/, methods: ['GET'] }, // SR crop stages
    { re: /^api\/health-actions\/plans\/\d+$/, methods: ['GET'] },           // one action
    // delete one Health Action plan; checked below to be an ACTION plan, so normal plans can't be deleted
    { re: /^api\/plans\/bulk\?ids=\d+$/, methods: ['DELETE'], actionPlanId: true },
    // archive one Health Action plan type; the body must be [id] of an ACTION plan type (checked below)
    { re: /^api\/plan-types\/bulk\/archive$/, methods: ['PUT'], actionPlanTypeBody: true }
];
const ALLOWED_GALLERY_PATHS = [/^api\/attachment(\?|$)/];

const STORAGE_HOST = /^(storage\.googleapis\.com|[a-z0-9.-]+\.storage\.googleapis\.com|[a-z0-9.-]+\.amazonaws\.com)$/i;
const CROPIN_HOST = /(^|\.)cropin\.(co\.in|in|com|ai)$/i;
const TENANT = /^[a-z0-9_-]{1,64}$/i;
const FORWARDED_HEADERS = ['authorization', 'accept', 'content-type'];

const zoneCache = new Map();

function getJson(url, headers) {
    return new Promise((resolve, reject) => {
        https.get(url, { headers: headers || {} }, r => {
            let body = '';
            r.on('data', c => (body += c));
            r.on('end', () => {
                let data = null;
                try { data = body ? JSON.parse(body) : null; } catch (e) { data = body; }
                resolve({ status: r.statusCode, data });
            });
        }).on('error', reject);
    });
}

function cropinUrl(value) {
    try {
        const u = new URL(value);
        return u.protocol === 'https:' && CROPIN_HOST.test(u.hostname) ? value.replace(/\/+$/, '') : null;
    } catch (e) { return null; }
}

/** Tenant -> {appHost, keyCloakHost}, cached per env+tenant. Falls back to the env default host. */
async function zone(env, tenant) {
    const key = env + '/' + tenant.toLowerCase();
    if (zoneCache.has(key)) return zoneCache.get(key);
    const cfg = ENVIRONMENTS[env];
    let appHost = null;
    let keyCloakHost = null;
    try {
        const r = await getJson(cfg.zoneLookup + '/' + encodeURIComponent(tenant));
        if (r.status === 200 && r.data) {
            appHost = cropinUrl(r.data.appHost);
            keyCloakHost = cropinUrl(r.data.keyCloakHost);
        }
    } catch (e) {
        console.warn('[ActionFeedbackConfig] Zone lookup failed for', tenant, '-', e.message);
    }
    if (!appHost) appHost = cfg.fallback.appHost;
    if (!keyCloakHost) keyCloakHost = cfg.fallback.keyCloakHost;
    const z = { appHost, keyCloakHost };
    zoneCache.set(key, z);
    return z;
}

/** The request body as a Buffer: JSON was already parsed by body-parser, anything else is streamed. */
function bodyBuffer(req) {
    const type = String(req.headers['content-type'] || '');
    if (/application\/json/i.test(type)) {
        return Promise.resolve(Buffer.from(JSON.stringify(req.body === undefined ? null : req.body), 'utf8'));
    }
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', c => {
            size += c.length;
            if (size > 32 * 1024 * 1024) { reject(Object.assign(new Error('Request body too large'), { status: 413 })); req.destroy(); return; }
            chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

async function proxy(req, res, env, tenant, service, apiPath) {
    const rule = service === 'gallery'
        ? (ALLOWED_GALLERY_PATHS.some(p => p.test(apiPath)) ? { methods: null } : null)
        : ALLOWED_FARM_PATHS.find(r => r.re.test(apiPath));
    if (!rule) return res.status(403).json({ message: 'This API is not allowed here: ' + service + '/' + apiPath });
    if (rule.methods && !rule.methods.includes(req.method)) {
        return res.status(405).json({ message: 'Only ' + rule.methods.join(' / ') + ' is allowed on ' + service + '/' + apiPath });
    }

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE';
    const body = hasBody ? await bodyBuffer(req) : null;

    // Safety check: archive takes exactly one ACTION plan type id
    let planTypeId = null;
    if (rule.actionPlanTypeBody) {
        let ids = null;
        try { ids = JSON.parse(body.toString('utf8')); } catch (e) { /* checked below */ }
        if (!Array.isArray(ids) || ids.length !== 1 || !Number.isInteger(ids[0]) || ids[0] <= 0) {
            return res.status(400).json({ message: 'Archive takes exactly one plan type id: [id]' });
        }
        planTypeId = ids[0];
    }

    const { appHost } = await zone(env, tenant);

    if (planTypeId) {
        // only ACTION plan types: v5 lists them with planTypeAction (older versions hide them)
        const check = await getJson(`${appHost}/services/farm/api/plan-types?page=0&size=2000&sort=id,desc`,
            { authorization: req.headers.authorization || '', accept: 'application/vnd.v5+json' });
        const pt = check.status === 200 && Array.isArray(check.data) && check.data.find(p => p.id === planTypeId);
        if (!pt || pt.planTypeAction !== 'ACTION') {
            return res.status(check.status === 401 ? 401 : 400).json({
                message: `Plan type ${planTypeId} is not a Health Action plan type${check.status !== 200 ? ' (check answered ' + check.status + ')' : ''}; not archived`
            });
        }
    }
    if (rule.actionPlanId) {
        // farm answers 404 here for a plan that is deleted or not a Health Action plan
        const planId = apiPath.match(/ids=(\d+)$/)[1];
        const check = await getJson(`${appHost}/services/farm/api/health-actions/plans/${planId}`,
            { authorization: req.headers.authorization || '', accept: 'application/json' });
        if (check.status !== 200) {
            return res.status(check.status === 401 ? 401 : 400).json({
                message: `Plan ${planId} is not a Health Action plan (check answered ${check.status}); not deleted`
            });
        }
    }

    const target = new URL(appHost + '/services/' + service + '/' + apiPath);
    const headers = {};
    FORWARDED_HEADERS.forEach(h => { if (req.headers[h]) headers[h] = req.headers[h]; });
    if (body) headers['content-length'] = body.length;

    const upstream = https.request(target, { method: req.method, headers }, up => {
        const out = { 'Content-Type': up.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' };
        ['x-total-count', 'link'].forEach(h => { if (up.headers[h]) out[h] = up.headers[h]; });
        res.writeHead(up.statusCode, out);
        up.pipe(res);
    });
    upstream.on('error', e => {
        if (!res.headersSent) res.status(502).json({ message: 'Gateway call failed: ' + e.message });
    });
    console.log(`[ActionFeedbackConfig] ${ENVIRONMENTS[env].label} ${tenant} ${req.method} /${service}/${apiPath}`);
    if (body) upstream.end(body); else upstream.end();
}

// ================= .xlsx reader (bulk create) =================
function unzip(buf) {
    let eocd = buf.length - 22;
    while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
    if (eocd < 0) throw Object.assign(new Error('Not an .xlsx file'), { status: 400 });
    const files = {};
    let p = buf.readUInt32LE(eocd + 16);
    for (let i = 0, n = buf.readUInt16LE(eocd + 10); i < n; i++) {
        const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
        const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
        const local = buf.readUInt32LE(p + 42), name = buf.toString('utf8', p + 46, p + 46 + nameLen);
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const raw = buf.subarray(start, start + size);
        files[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
        p += 46 + nameLen + extraLen + commentLen;
    }
    return files;
}
const xmlText = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, d) => String.fromCharCode(d)).replace(/&amp;/g, '&');
function readXlsx(buf) {
    const files = unzip(buf);
    const get = n => (files[n] ? files[n].toString('utf8') : '');
    const shared = [...get('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)]
        .map(m => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => xmlText(t[1])).join(''));
    const rels = get('xl/_rels/workbook.xml.rels');
    const col = ref => ref.replace(/\d+/g, '').split('').reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
    const sheets = [];
    for (const s of get('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)) {
        const name = xmlText((s[0].match(/name="([^"]*)"/) || [])[1] || '');
        const rid = (s[0].match(/r:id="([^"]*)"/) || [])[1];
        const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(r => r[0]).find(r => r.includes(`Id="${rid}"`));
        const target = rel && rel.match(/Target="([^"]*)"/)[1].replace(/^\/?(xl\/)?/, 'xl/');
        const rows = [];
        for (const r of get(target).matchAll(/<row\b[^>]*?r="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
            const row = [];
            for (const c of (r[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
                const ref = (c[1].match(/r="([A-Z]+)\d+"/) || [])[1]; if (!ref) continue;
                const t = (c[1].match(/t="([^"]*)"/) || [])[1];
                const v = ((c[2] || '').match(/<v>([\s\S]*?)<\/v>/) || [])[1];
                const val = t === 's' ? shared[Number(v)]
                    : t === 'inlineStr' ? [...(c[2] || '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => xmlText(x[1])).join('')
                        : v != null ? xmlText(v) : '';
                row[col(ref)] = val == null ? '' : String(val);
            }
            rows[Number(r[1]) - 1] = Array.from(row, x => x || '');
        }
        sheets.push({ name, hidden: /state="(hidden|veryHidden)"/.test(s[0]), rows: Array.from(rows, x => x || []) });
    }
    return sheets;
}

// ================= .xlsx writer (templates with dropdowns) =================
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0;
});
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
    const locals = [], centrals = []; let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const data = Buffer.from(text, 'utf8'), packed = zlib.deflateRawSync(data), nm = Buffer.from(name, 'utf8'), crc = crc32(data);
        const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6);
        head.writeUInt16LE(8, 8); head.writeUInt32LE(crc, 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22);
        head.writeUInt16LE(nm.length, 26);
        const cen = Buffer.alloc(46); cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6);
        cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(packed.length, 20);
        cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(nm.length, 28); cen.writeUInt32LE(offset, 42);
        locals.push(head, nm, packed); centrals.push(cen, nm);
        offset += 30 + nm.length + packed.length;
    }
    const cd = Buffer.concat(centrals), end = Buffer.alloc(22), n = Object.keys(files).length;
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
}
const xmlEsc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
const colName = i => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };
function writeXlsx(spec) {
    const sheets = (spec.sheets || []).slice(0, 10);
    if (!sheets.length) throw Object.assign(new Error('No sheet'), { status: 400 });
    const files = {
        '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
            + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
            + sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
            + '</Types>',
        '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
            + sheets.map((s, i) => `<sheet name="${xmlEsc(String(s.name).slice(0, 31))}" sheetId="${i + 1}"${s.hidden ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`).join('')
            + '</sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
            + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
        'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
            + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
            + '<fill><patternFill patternType="solid"><fgColor rgb="FFE8F4FC"/></patternFill></fill></fills>'
            + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
            + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
            + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
            + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>'
            + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
    };
    sheets.forEach((s, i) => {
        const rows = (s.rows || []).slice(0, 5000);
        const lists = (spec.lists || []).filter(l => l.sheet === s.name);
        const cols = (s.widths || []).map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${Number(w) || 12}" customWidth="1"/>`).join('');
        files[`xl/worksheets/sheet${i + 1}.xml`] = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            + (s.hidden ? '' : '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>')
            + (cols ? `<cols>${cols}</cols>` : '') + '<sheetData>'
            + rows.map((r, ri) => `<row r="${ri + 1}">${(r || []).map((v, ci) => v == null || v === '' ? ''
                : `<c r="${colName(ci)}${ri + 1}" t="inlineStr"${!s.hidden && ri === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`).join('')}</row>`).join('')
            + '</sheetData>'
            + (lists.length ? `<dataValidations count="${lists.length}">${lists.map(l => '<dataValidation type="list" allowBlank="1" showErrorMessage="1" '
                + `errorTitle="Not in the list" error="Pick a value from the dropdown." sqref="${colName(l.col)}2:${colName(l.col)}1000"><formula1>${xmlEsc(l.source)}</formula1></dataValidation>`).join('')}</dataValidations>` : '')
            + '</worksheet>';
    });
    return zip(files);
}

// ================= routes =================
function registerActionFeedbackConfigRoutes(app) {
    // Environments offered on the login screen
    app.get(`${BASE}/environments`, (req, res) => {
        res.json(Object.entries(ENVIRONMENTS).map(([id, e]) => ({ id, label: e.label, tenantList: !!e.tenantsApi })));
    });

    // Zone lookup: tenant -> appHost / keyCloakHost
    app.get(`${BASE}/zone/:env/:tenant`, async (req, res) => {
        const { env, tenant } = req.params;
        if (!ENVIRONMENTS[env] || !TENANT.test(tenant)) return res.status(400).json({ message: 'Bad environment or tenant' });
        try {
            res.set('Cache-Control', 'no-store').json(await zone(env, tenant));
        } catch (e) {
            res.status(e.status || 502).json({ message: e.message });
        }
    });

    // Tenant list (QA only; needs a token). Empty list elsewhere.
    app.get(`${BASE}/tenants/:env`, async (req, res) => {
        const e = ENVIRONMENTS[req.params.env];
        if (!e) return res.status(400).json({ message: 'Unknown environment' });
        if (!e.tenantsApi) return res.json([]);
        try {
            const r = await getJson(e.tenantsApi, { Authorization: req.headers.authorization || '', Accept: 'application/json' });
            if (r.status !== 200 || !Array.isArray(r.data)) {
                return res.status(r.status === 200 ? 502 : r.status).json({ message: 'Tenant list failed (' + r.status + ')' });
            }
            res.json(r.data.map(t => ({ name: t.name, customerName: t.customerName })).filter(t => t.name));
        } catch (err) {
            res.status(502).json({ message: 'Tenant list failed: ' + err.message });
        }
    });

    // Farm / gallery proxy
    const forward = service => async (req, res) => {
        const { env, tenant } = req.params;
        if (!ENVIRONMENTS[env] || !TENANT.test(tenant)) return res.status(400).json({ message: 'Bad environment or tenant' });
        const query = req.originalUrl.indexOf('?') >= 0 ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
        try {
            await proxy(req, res, env, tenant, service, req.params[0] + query);
        } catch (e) {
            console.error('[ActionFeedbackConfig] proxy error:', e);
            if (!res.headersSent) res.status(e.status || 502).json({ message: e.message });
        }
    };
    // Only the verbs the allowlist can answer; anything else never reaches a Cropin host.
    ['get', 'post', 'put', 'delete'].forEach(verb => {
        app[verb](`${BASE}/proxy/:env/:tenant/*`, forward('farm'));
        app[verb](`${BASE}/gallery/:env/:tenant/*`, forward('gallery'));
    });

    // PUT a file to a signed storage URL from the gallery (the bucket may not allow browser CORS)
    app.put(`${BASE}/upload`, (req, res) => {
        let target;
        try { target = new URL(req.query.url); } catch (e) { return res.status(400).json({ message: 'Bad upload URL' }); }
        if (target.protocol !== 'https:' || !STORAGE_HOST.test(target.hostname)) {
            return res.status(403).json({ message: 'Upload host not allowed' });
        }
        const headers = {};
        ['content-type', 'content-length'].forEach(h => { if (req.headers[h]) headers[h] = req.headers[h]; });
        const up = https.request(target, { method: 'PUT', headers }, r => {
            let body = '';
            r.on('data', c => (body += c));
            r.on('end', () => {
                if (r.statusCode < 300) res.json({ ok: true });
                else res.status(r.statusCode).json({ message: 'Upload failed (' + r.statusCode + '): ' + body.slice(0, 300) });
            });
        });
        up.on('error', e => { if (!res.headersSent) res.status(502).json({ message: 'Upload failed: ' + e.message }); });
        req.pipe(up);
    });

    // Build the bulk-create Excel template
    app.post(`${BASE}/xlsx-build`, (req, res) => {
        const spec = req.body;
        if (!spec || !Array.isArray(spec.sheets)) return res.status(400).json({ message: 'Send { sheets: [...] }' });
        try {
            const buf = writeXlsx(spec);
            res.writeHead(200, {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Length': buf.length,
                'Cache-Control': 'no-store'
            });
            res.end(buf);
        } catch (e) {
            res.status(e.status || 500).json({ message: e.message });
        }
    });

    // Read an uploaded .xlsx (raw bytes in the body)
    app.post(`${BASE}/xlsx`, async (req, res) => {
        try {
            const buf = await bodyBuffer(req);
            res.set('Cache-Control', 'no-store').json(readXlsx(buf));
        } catch (e) {
            res.status(e.status || 400).json({ message: e.message });
        }
    });
}

module.exports = { registerActionFeedbackConfigRoutes, ENVIRONMENTS, ALLOWED_FARM_PATHS, readXlsx, writeXlsx };
