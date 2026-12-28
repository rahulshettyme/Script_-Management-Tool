// =============================================================================
// Actions Configuration — page logic (admin-only operation).
//
// Two screens, as in the Health Actions admin reference
// (PLAN-TYPES-AND-CROP-VARIETIES-REFERENCE.md, section 19):
//   • Action Plan Types — the forms a field user fills when doing an action (ACTION plan types).
//   • Action configuration — per variety, a matrix of SR crop stages × indicators × status; each cell
//                            holds up to two actions (Critical, Sub-Optimal).
//
// Differences from the reference, for this workbench:
//   • Login is the same tenant + username + password Cropin SSO login the Translation operation uses
//     (no Keycloak redirect, which cannot work inside the operation iframe).
//   • Every Cropin call goes through this tool's own backend
//     (/api/operations/action-feedback-config/..., operations/action_feedback_config/..._routes.js).
//   • Admin gating and the Back button come from action_feedback_config_bridge.js.
// Nothing here touches script execution or any other operation.
// =============================================================================
(() => {
    'use strict';

    const API = '/api/operations/action-feedback-config';
    const SSO_CONFIG = {
        qa: 'https://v2sso-gcp.cropin.co.in',
        uat: 'https://v2sso-uat-gcp.cropin.co.in',
        prod: 'https://sso.sg.cropin.in'
    };
    const LS = { token: 'afc_token', env: 'afc_env', tenant: 'afc_tenant', user: 'afc_username', exp: 'afc_exp' };

    const $ = id => document.getElementById(id);
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const show = (el, on) => { if (el) el.classList.toggle('afc-hidden', !on); };

    const V5 = 'application/vnd.v5+json';
    const INDICATORS = [
        { id: 'GERMINATION', label: 'Germination' }, { id: 'VIGOR', label: 'Crop Vigor' },
        { id: 'WATER_STATUS', label: 'Crop Water Stress' }, { id: 'NUTRITION', label: 'Crop Nutrition' }
    ];
    const STATUSES = [
        { id: 'CRITICAL', key: 'critical', label: 'Critical', ico: '<i class="ico c">!</i>' },
        { id: 'SUBOPTIMAL', key: 'suboptimal', label: 'Sub-Optimal', ico: '<i class="ico s">&#9888;</i>' }
    ];
    const IND_LABEL = id => (INDICATORS.find(i => i.id === id) || {}).label || id;
    const statusLabel = s => ({ CRITICAL: 'Critical', SUBOPTIMAL: 'Sub-Optimal' })[String(s || '').toUpperCase()] || s || '';
    const STANDARD_ATTRIBUTES = ['PLAN_NAME', 'DESCRIPTION', 'ATTACH_IMAGE', 'DATE_OF_ACTION'];
    const IMAGE_HOLDER = 'data.information.imageMultiplehldr';
    const MAX_IMAGES = 10, MAX_IMAGE_BYTES = 10 * 1024 * 1024;

    let envs = [], session = null, planTypes = null, crops = null, matrix = null, variety = null;

    const toast = msg => {
        const t = $('toast');
        t.textContent = msg;
        t.classList.remove('afc-hidden');
        clearTimeout(t._h);
        t._h = setTimeout(() => t.classList.add('afc-hidden'), 3500);
    };
    const envLabel = id => (envs.find(e => e.id === id) || {}).label || String(id || '').toUpperCase();
    const isProd = () => session && session.env === 'prod';

    // ================= session =================
    function jwtPayload(token) {
        try {
            const b = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            return JSON.parse(decodeURIComponent(atob(b + '==='.slice((b.length + 3) % 4)).split('')
                .map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')));
        } catch (e) { return null; }
    }
    function jwtExp(token) { const p = jwtPayload(token); return p && p.exp ? p.exp * 1000 : 0; }

    function loadSession() {
        const token = localStorage.getItem(LS.token);
        const exp = Number(localStorage.getItem(LS.exp) || 0);
        if (!token || !exp || exp < Date.now() + 30000) return null;
        return {
            token, exp,
            env: localStorage.getItem(LS.env) || 'qa',
            tenant: localStorage.getItem(LS.tenant) || '',
            user: localStorage.getItem(LS.user) || ''
        };
    }
    function storeSession(s) {
        localStorage.setItem(LS.token, s.token);
        localStorage.setItem(LS.exp, String(s.exp));
        localStorage.setItem(LS.env, s.env);
        localStorage.setItem(LS.tenant, s.tenant);
        localStorage.setItem(LS.user, s.user);
    }
    function clearSession() {
        Object.values(LS).forEach(k => localStorage.removeItem(k));
        session = null;
    }

    function showLogin(error) {
        show($('screen-app'), false);
        show($('screen-login'), true);
        show($('session-banner'), false);
        show($('logout-btn'), false);
        show($('env-chip'), false);
        show($('tenant-chip'), false);
        const err = $('login-error');
        err.textContent = error || '';
        err.style.display = error ? 'block' : 'none';
        $('password').value = '';
    }

    function showApp() {
        planTypes = null; crops = null;
        show($('screen-login'), false);
        show($('screen-app'), true);
        show($('session-banner'), true);
        show($('logout-btn'), true);
        show($('env-chip'), true);
        show($('tenant-chip'), true);
        $('env-chip').textContent = envLabel(session.env);
        $('env-chip').classList.toggle('prod', isProd());
        $('tenant-chip').textContent = session.tenant;
        $('session-info-text').textContent =
            `Logged in as ${session.user || '—'} · ${envLabel(session.env)} · tenant ${session.tenant}`;
        nav('home');
    }

    // Called by the bridge when admin access is taken away while a session is open.
    window.afcForceLogout = function () {
        clearSession();
        showLogin();
    };

    // ================= login =================
    async function loadEnvironments() {
        try {
            envs = await (await fetch(`${API}/environments`)).json();
        } catch (e) {
            envs = [{ id: 'qa', label: 'QA', tenantList: true }, { id: 'uat', label: 'UAT' }, { id: 'prod', label: 'PROD' }];
        }
        const last = localStorage.getItem(LS.env) || 'qa';
        $('env').innerHTML = envs.map(e => `<option value="${esc(e.id)}"${e.id === last ? ' selected' : ''}>${esc(e.label)}</option>`).join('');
        $('tenant').value = localStorage.getItem(LS.tenant) || '';
        fillTenantList();
    }

    function fillTenantList() {
        const env = $('env').value;
        const list = JSON.parse(localStorage.getItem('afc_tenants_' + env) || '[]');
        $('tenant-list').innerHTML = list.map(t => `<option value="${esc(t.name)}">${esc(t.customerName || '')}</option>`).join('');
        const e = envs.find(x => x.id === env) || {};
        $('tenant-hint').textContent = list.length
            ? `${list.length} tenants (saved from your last login on ${envLabel(env)}).`
            : (e.tenantList ? `Type the tenant; the list is saved after your first login on ${envLabel(env)}.` : 'Type the tenant (company domain).');
    }

    async function cacheTenantList() {
        try {
            const r = await fetch(`${API}/tenants/${session.env}`, { headers: { Authorization: 'Bearer ' + session.token } });
            if (!r.ok) return;
            const list = await r.json();
            if (list.length) localStorage.setItem('afc_tenants_' + session.env, JSON.stringify(list));
        } catch (e) { /* the list is optional */ }
    }

    async function doLogin() {
        const env = $('env').value;
        const tenant = $('tenant').value.trim().toLowerCase();
        const username = $('username').value.trim();
        const password = $('password').value;
        const err = m => { const el = $('login-error'); el.textContent = m; el.style.display = 'block'; };
        $('login-error').style.display = 'none';

        if (!/^[a-z0-9_-]{1,64}$/.test(tenant)) return err('Enter a valid tenant name.');
        if (!username || !password) return err('Username and Password are required.');
        if (env === 'prod' && !confirm(`Log in to PRODUCTION tenant "${tenant}"?`)) return;

        const btn = $('login-btn');
        btn.disabled = true;
        const label = btn.innerHTML;
        btn.innerHTML = '<span class="material-icons" style="font-size:1rem;">hourglass_top</span> Authenticating…';
        try {
            // The tenant's own SSO host (multizone lookup); SSO_CONFIG is only the fallback.
            let sso = SSO_CONFIG[env];
            try {
                const z = await (await fetch(`${API}/zone/${env}/${encodeURIComponent(tenant)}`)).json();
                if (z && z.keyCloakHost) sso = z.keyCloakHost.replace(/\/+$/, '');
            } catch (e) { /* fall back to the environment's default SSO host */ }

            const body = new URLSearchParams({
                username, password, grant_type: 'password',
                client_id: 'resource_server', client_secret: 'resource_server', scope: 'openid'
            });
            const res = await fetch(`${sso}/auth/realms/${encodeURIComponent(tenant)}/protocol/openid-connect/token`,
                { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
            if (!res.ok) throw new Error(`Auth failed: ${res.status} ${res.statusText}`);
            const data = await res.json();
            if (!data.access_token) throw new Error('No access_token in response.');

            const token = data.access_token;
            session = {
                env, tenant, token, user: username,
                exp: jwtExp(token) || Date.now() + Number(data.expires_in || 3600) * 1000
            };
            storeSession(session);
            $('password').value = '';
            cacheTenantList();
            showApp();
        } catch (e) {
            err(e.message);
        } finally {
            btn.disabled = false;
            btn.innerHTML = label;
        }
    }

    window.doAfcLogout = function () {
        clearSession();
        showLogin();
    };

    // ================= API =================
    async function api(method, path, { body, accept, form, service } = {}) {
        if (!session || session.exp < Date.now()) {
            clearSession();
            showLogin('Your session expired, please log in again.');
            throw new Error('Session expired');
        }
        const headers = { Authorization: 'Bearer ' + session.token, Accept: accept || 'application/json' };
        let payload = form;
        if (!form && body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
        const base = service === 'gallery' ? `${API}/gallery` : `${API}/proxy`;
        const res = await fetch(`${base}/${session.env}/${session.tenant}/${path}`, { method, headers, body: payload });
        const text = await res.text();
        let data; try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
        if (res.status === 401) { clearSession(); showLogin('Your session ended, please log in again.'); }
        if (!res.ok) {
            const msg = data && typeof data === 'object'
                ? (data.detail || data.title || data.message || JSON.stringify(data))
                : (text || res.statusText);
            const e = new Error(msg); e.status = res.status; throw e;
        }
        return { data, total: Number(res.headers.get('x-total-count') || 0) };
    }

    // ================= navigation =================
    function nav(view) {
        ['home', 'planTypes', 'crops', 'matrix'].forEach(v => show($('v-' + v), v === view));
        document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active',
            b.dataset.nav === view || (view === 'matrix' && b.dataset.nav === 'crops')));
        if (view === 'planTypes') loadPlanTypes().then(renderPlanTypes, e => { $('ptTable').innerHTML = `<span class="err">${esc(e.message)}</span>`; });
        if (view === 'crops') loadCrops();
    }
    document.addEventListener('click', e => {
        const b = e.target.closest ? e.target.closest('[data-nav]') : null;
        if (b && session) nav(b.dataset.nav);
    });

    // ================= plan types =================
    async function loadPlanTypes(force) {
        if (planTypes && !force) return planTypes;
        const { data } = await api('GET', 'api/plan-types?page=0&size=2000&sort=id,desc', { accept: V5 });
        planTypes = (data || []).filter(p => p.planTypeAction === 'ACTION');
        return planTypes;
    }
    const activePlanTypes = () => (planTypes || []).filter(p => !p.isArchived);
    const attrs = p => ((p && p.data && p.data.customAttributes) || []).filter(a => !a.hidden);

    let ptFilter = 'active';
    $('ptFilter').addEventListener('click', e => {
        const b = e.target.closest('[data-f]'); if (!b) return;
        ptFilter = b.dataset.f;
        [...$('ptFilter').children].forEach(x => x.classList.toggle('active', x === b));
        renderPlanTypes();
    });

    function renderPlanTypes() {
        const shown = planTypes.filter(p => ptFilter === 'all' || (ptFilter === 'archived') === !!p.isArchived);
        $('ptCount').textContent = `(${shown.length} of ${planTypes.length})`;
        if (!shown.length) {
            $('ptTable').innerHTML = `<span class="muted">${planTypes.length ? 'No ' + ptFilter + ' action plan types.' : 'No action plan types yet. Click "+ Create".'}</span>`;
            return;
        }
        $('ptTable').innerHTML = `<table><thead><tr><th>Id</th><th>Name</th><th>Custom Fields</th><th>Status</th><th></th></tr></thead><tbody>${shown.map(p => `<tr><td>${esc(p.id)}</td><td><b>${esc(p.name)}</b><div class="small muted">${esc(p.description || '')}</div></td>
        <td class="small">${attrs(p).map(a => `${esc(a.label)} <span class="muted">(${esc(a.type)}${a.validation && a.validation.required ? ', required' : ''})</span>`).join('<br>') || '<span class="muted">none</span>'}</td>
        <td>${p.isArchived ? '<span class="muted">Archived</span>' : '<span class="ok">Active</span>'}</td>
        <td>${p.isArchived ? '' : `<button data-archive="${esc(p.id)}" style="color:var(--danger); border-color:var(--danger)">Archive</button>`}</td></tr>`).join('')}</tbody></table>`;
    }

    // Archive: farm archives the plan type and all its plans (actions) and closes their open tasks.
    // There is no unarchive in farm services.
    $('ptTable').addEventListener('click', async e => {
        const b = e.target.closest('[data-archive]'); if (!b) return;
        const p = planTypes.find(x => String(x.id) === b.dataset.archive); if (!p) return;
        const where = isProd() ? `PRODUCTION (${session.tenant})` : `${envLabel(session.env)} (${session.tenant})`;
        if (!confirm(`Archive the plan type "${p.name}" (id ${p.id}) in ${where}?\n\nAll actions using it are archived too and their open tasks are closed. Filled tasks are kept. It can't be unarchived from here.`)) return;
        b.disabled = true; b.textContent = 'Archiving…';
        try {
            const { data } = await api('PUT', 'api/plan-types/bulk/archive', { body: [p.id] });
            toast(data && Number(data.PlanTypesArchived) === 0
                ? `"${p.name}" was not archived: another plan type refers to it`
                : `"${p.name}" archived`);
            await loadPlanTypes(true); renderPlanTypes();
        } catch (err) { toast(err.message); b.disabled = false; b.textContent = 'Archive'; }
    });

    // ── create plan type modal ──
    let ptFields = [], ptAfterSave = null;
    const FIELD_TYPES = ['Text', 'Long Text', 'Number', 'Percentage', 'Currency', 'Date', 'Drop down', 'Multi-Select',
        'Email', 'Phone Number', 'URL Text', 'Text QR Code', 'Image', 'File Upload', 'GeoTag', 'Capture Signature'];
    const HAS_OPTIONS = ['Drop down', 'Multi-Select'];
    const MEDIA_TYPES = ['Image', 'File Upload', 'GeoTag', 'Capture Signature'];
    const splitOptions = s => [...new Set(String(s || '').split(',').map(o => o.trim()).filter(Boolean))];

    function fieldCode(label, index) {
        let s = (label || '').split(' ').map(w => w.replace(/[`~!@#$%^&*()_|+\-=?;:'",.<>{}\[\]\\\/]/g, '')).join('');
        if (!/^[0-9]*$/.test(s)) while (/^[0-9]/.test(s)) s = s.slice(1);
        if (!/^[\x00-\x7F]*$/.test(s) || /^[0-9]*$/.test(s)) return 'Attr' + index;
        return s.slice(0, 10 - String(index).length) + index;
    }

    function openPtModal(afterSave) {
        ptAfterSave = afterSave || null;
        $('ptName').value = ''; $('ptDesc').value = ''; $('ptMsg').textContent = '';
        ptFields = [{ label: '', type: 'Text', required: true }];
        renderPtFields();
        show($('ptModal'), true);
        $('ptName').focus();
    }

    function renderPtFields() {
        $('ptFields').innerHTML = ptFields.map((f, i) => `<tr>
      <td><input data-i="${i}" data-k="label" value="${esc(f.label)}" placeholder="e.g. Product / Chemical name"></td>
      <td><select data-i="${i}" data-k="type">${FIELD_TYPES.map(t => `<option${t === f.type ? ' selected' : ''}>${t}</option>`).join('')}</select>${HAS_OPTIONS.includes(f.type) ? `<input class="small" data-i="${i}" data-k="options" value="${esc(f.options || '')}" placeholder="Options, comma separated" style="margin-top:4px">` : ''}${MEDIA_TYPES.includes(f.type) ? '<div class="small muted">Filled from the mobile / web app, not in this tool</div>' : ''}</td>
      <td><input type="checkbox" data-i="${i}" data-k="required" ${f.required ? 'checked' : ''} style="width:auto"></td>
      <td class="small muted" style="font-family:Consolas,monospace">${esc(fieldCode(f.label, i))}</td>
      <td><button class="link" data-remove="${i}" title="Remove">&times;</button></td></tr>`).join('');
    }

    $('ptFields').addEventListener('input', e => {
        const i = e.target.dataset.i, k = e.target.dataset.k; if (i == null) return;
        ptFields[i][k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
        if (k === 'type') { renderPtFields(); return; }
        if (k === 'label') e.target.closest('tr').children[3].textContent = fieldCode(e.target.value, Number(i));
    });
    $('ptFields').addEventListener('click', e => {
        if (e.target.dataset.remove != null) { ptFields.splice(Number(e.target.dataset.remove), 1); renderPtFields(); }
    });
    $('ptAddField').onclick = () => { ptFields.push({ label: '', type: 'Text', required: false }); renderPtFields(); };
    $('newPtBtn').onclick = () => openPtModal();

    $('ptSave').onclick = async () => {
        const msg = m => { $('ptMsg').innerHTML = `<span class="err">${esc(m)}</span>`; };
        const name = $('ptName').value.replace(/\s+/g, ' ').trim();
        if (!name) return msg('Name is required');
        if (!ptFields.length) return msg('Add at least one field');
        if (ptFields.some(f => !f.label.trim())) return msg('Every field needs a label');
        const labels = ptFields.map(f => f.label.trim().toLowerCase());
        if (new Set(labels).size !== labels.length) return msg('Field labels must be unique');
        if (ptFields.some(f => f.label.trim().length > 50)) return msg('A field label can have at most 50 characters');
        const noOpts = ptFields.find(f => HAS_OPTIONS.includes(f.type) && !splitOptions(f.options).length);
        if (noOpts) return msg(`Add options for "${noOpts.label.trim()}" (comma separated)`);
        const media = ptFields.filter(f => MEDIA_TYPES.includes(f.type) && f.required).map(f => f.label.trim());
        if (media.length && !confirm(`${media.join(', ')} ${media.length > 1 ? 'are' : 'is'} required but can't be filled in this tool (photo, file, location or signature): actions of this plan type can then only be filled from the mobile / web app. Continue?`)) return;
        if (isProd() && !confirm(`Create the plan type "${name}" in PRODUCTION (${session.tenant})?`)) return;

        const body = {
            name, description: $('ptDesc').value.trim(), planTypeAction: 'ACTION',
            dataCollection: false, zoneSampleCollection: false,
            data: {
                standardAttributes: STANDARD_ATTRIBUTES, columnHeaderAttributes: [],
                customAttributes: ptFields.map((f, i) => ({
                    name: fieldCode(f.label, i), type: f.type, label: f.label.trim(),
                    options: HAS_OPTIONS.includes(f.type) ? splitOptions(f.options) : [],
                    condition: false, hasCalculation: false,
                    validation: { fixed: false, required: !!f.required, multiple: f.type === 'Multi-Select' },
                    hidden: false
                }))
            },
            smartComputeScreenConfigData: {}
        };
        $('ptSave').disabled = true; $('ptMsg').textContent = 'Saving…';
        try {
            const { data } = await api('POST', 'api/plan-types', { body });
            show($('ptModal'), false);
            toast(`Plan type "${data.name}" created (id ${data.id})`);
            await loadPlanTypes(true);
            if (!$('v-planTypes').classList.contains('afc-hidden')) renderPlanTypes();
            if (ptAfterSave) ptAfterSave(data);
        } catch (e) { msg(e.message); }
        finally { $('ptSave').disabled = false; }
    };

    // ================= crops =================
    async function loadCrops() {
        $('cropTable').className = 'muted';
        $('cropTable').textContent = 'Loading…';
        try {
            const { data } = await api('POST', 'api/crops/details/filter?page=0&size=1000&sort=name,asc', { body: {} });
            crops = data || [];
            renderCrops();
        } catch (e) { $('cropTable').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
    }

    const collapsed = new Set();
    function renderCrops() {
        const q = $('cropSearch').value.trim().toLowerCase();
        const matches = n => !q || (n.name || '').toLowerCase().includes(q) || String(n.id) === q || (n.children || []).some(matches);
        let rows = '';
        const node = (v, depth, cropName) => {
            const kids = v.children || [];
            const open = !collapsed.has('v' + v.id);
            rows += `<tr class="${['var', 'sub', 'sub2'][Math.min(depth, 2)]}">
        <td class="name">${kids.length ? `<button class="caret" data-toggle="v${v.id}">${open ? '&#9660;' : '&#9654;'}</button>` : ''}${esc(v.name)}
          <span class="small muted" style="font-weight:400"> #${esc(v.id)}</span></td>
        <td>${esc(v.expectedHarvestDays == null ? '' : v.expectedHarvestDays)}</td><td>${esc(v.companyName || '')}</td>
        <td style="text-align:right"><button class="primary" data-variety="${esc(v.id)}" data-vname="${esc(v.name)}" data-cname="${esc(cropName)}">Create Action</button></td></tr>`;
            if (open) kids.filter(k => !q || matches(k) || (v.name || '').toLowerCase().includes(q)).forEach(k => node(k, depth + 1, cropName));
        };
        (crops || []).filter(matches).forEach(c => {
            const open = !collapsed.has('c' + c.id);
            rows += `<tr class="crop"><td colspan="4"><button class="caret" data-toggle="c${c.id}">${open ? '&#9660;' : '&#9654;'}</button>${esc(c.name)}</td></tr>`;
            if (open) (c.children || []).filter(v => !q || matches(v) || (c.name || '').toLowerCase().includes(q)).forEach(v => node(v, 0, c.name));
        });
        $('cropCount').textContent = `(${(crops || []).length})`;
        $('cropTable').className = '';
        $('cropTable').innerHTML = rows
            ? `<table><thead><tr><th>Crop / Variety Name</th><th>Days To Harvest</th><th>Created By</th><th style="text-align:right">Action</th></tr></thead><tbody>${rows}</tbody></table>`
            : '<div class="muted">No crops found.</div>';
    }
    $('cropSearch').addEventListener('input', renderCrops);
    $('cropTable').addEventListener('click', e => {
        const t = e.target.closest('[data-toggle]');
        if (t) { const k = t.dataset.toggle; collapsed.has(k) ? collapsed.delete(k) : collapsed.add(k); renderCrops(); return; }
        const b = e.target.closest('[data-variety]');
        if (b) openMatrix({ id: Number(b.dataset.variety), name: b.dataset.vname, cropName: b.dataset.cname });
    });

    // ================= matrix =================
    let srStages = { names: null, days: {}, nextDays: {}, note: '' };
    const FALLBACK = 'only stages that already have actions are shown';
    const NO_SR_MAPPING = "This variety's crop has no SR crop mapping. Please do the mapping; once it is mapped, actions can be created.";

    async function openMatrix(v) {
        variety = v;
        $('mxTitle').textContent = v.name;
        $('mxDesc').textContent = `${v.cropName} · variety ${v.id} · Health Actions`;
        nav('matrix');
        await reloadMatrix();
    }
    $('mxBack').onclick = () => nav('crops');

    async function reloadMatrix() {
        $('mxTable').className = 'muted';
        $('mxTable').textContent = 'Loading…';
        try {
            const [{ data }, sr] = await Promise.all([
                api('GET', `api/health-actions/varieties/${variety.id}`), loadSrStages(), loadPlanTypes()
            ]);
            matrix = data; srStages = sr; renderMatrix();
        } catch (e) {
            $('mxTable').innerHTML = `<span class="err">${esc(e.status === 404 ? 'Variety not found' : e.message)}</span>`;
        }
    }

    async function loadSrStages() {
        try {
            const { data } = await api('GET', `api/health-actions/varieties/${variety.id}/crop-stages`);
            const list = ((data && data.stages) || []).filter(s => s.gddCropStageName);
            // SR returns the stages in GDD order, each with the day after sowing it STARTS on. A stage runs
            // until the next one starts, so its end day comes from its successor (dayRangeLabel below).
            const days = {}, nextDays = {};
            list.forEach((s, i) => {
                if (s.days == null) return;
                const k = key(s.gddCropStageName);
                days[k] = s.days;
                const next = list[i + 1];
                if (next && next.days != null) nextDays[k] = next.days;
            });
            return list.length
                ? { names: list.map(s => s.gddCropStageName), days, nextDays, note: `Crop stages from SR (crop ${data.srCropId}), in GDD order.` }
                : { names: null, days: {}, nextDays: {}, note: `${(data && data.message) || 'No SR crop stages'}; ${FALLBACK}.` };
        } catch (e) {
            return {
                names: null, days: {}, nextDays: {}, note: e.status === 404 || e.status === 405
                    ? `The SR crop stages API is not deployed on ${envLabel(session.env)} farm services yet; ${FALLBACK}.`
                    : `SR crop stages unavailable (${e.message}); ${FALLBACK}.`
            };
        }
    }

    const stageName = s => s.gddCropStageName || s.stage;
    const key = s => String(s || '').trim().toLowerCase();
    function cellOf(stage, ind) {
        const row = (matrix.stages || []).find(s => key(stageName(s)) === key(stage));
        return (row && (row.cells || []).find(c => c.healthIndicator === ind)) || {};
    }
    const hasActions = row => (row.cells || []).some(c => STATUSES.some(st => c[st.key]));
    function stages() {
        const names = [];
        const add = n => { if (n && !names.some(x => key(x) === key(n))) names.push(n); };
        (srStages.names || []).forEach(add);
        (matrix.stages || []).filter(hasActions).map(stageName).forEach(add);
        return names;
    }
    const isSrStage = stage => !!srStages.names && srStages.names.some(n => key(n) === key(stage));
    const notInSr = stage => !isSrStage(stage);
    const stageDays = stage => srStages.days[key(stage)];
    const stageNextDays = stage => srStages.nextDays[key(stage)];
    // Row label under the stage name. A stage starts on `days` and runs until the day before the next SR
    // stage starts, so SR [26, 44, 76] reads "Day 26 to 43", "Day 44 to 75", "Day 76". The last stage (and
    // any stage whose successor has no day) has no end day. Self-contained: the regression test calls it.
    function dayRangeLabel(days, nextDays) {
        if (days == null) return '';
        return (nextDays != null && nextDays > days)
            ? `Day ${days} to ${nextDays - 1} after sowing`
            : `Day ${days} after sowing`;
    }

    function renderMatrix() {
        const list = stages();
        if (!list.length) {
            $('mxTable').innerHTML = srStages.names ? '<span class="muted">No crop stages.</span>' : `<div class="note">${esc(NO_SR_MAPPING)}</div>`;
            $('mxSource').textContent = '';
            return;
        }
        $('mxSource').textContent = srStages.names ? srStages.note : NO_SR_MAPPING;
        $('mxTable').className = '';
        $('mxTable').innerHTML = `<table class="matrix"><thead><tr><th>Crop Stage</th>${INDICATORS.map(i => `<th>${i.label}</th>`).join('')}<th>Status</th></tr></thead><tbody>${list.map(stage => {
            let setCount = 0;
            const cells = INDICATORS.map(ind => {
                const c = cellOf(stage, ind.id);
                const plans = STATUSES.map(s => ({ s, p: c[s.key] }));
                const n = plans.filter(x => x.p).length; setCount += n;
                if (!n) {
                    return notInSr(stage)
                        ? '<td><div class="cell empty" style="cursor:default" title="Not an SR crop stage: no new actions">—</div></td>'
                        : `<td><div class="cell empty" data-stage="${esc(stage)}" data-ind="${ind.id}">+ Not Set</div></td>`;
                }
                return `<td><div class="cell set" data-stage="${esc(stage)}" data-ind="${ind.id}"><div class="cnt">${n} action${n > 1 ? 's' : ''}:</div>${plans.map(({ s, p }) => p
                    ? `<div class="act">${s.ico}<div>${esc(p.title || p.name || '')}<small>${s.label}</small></div></div>`
                    : `<div class="act missing">${s.ico}<div>Not set<small>${s.label}</small></div></div>`).join('')}</div></td>`;
            }).join('');
            const status = setCount === INDICATORS.length * 2 ? 'Configured' : setCount ? 'Partial' : 'Not Set';
            const dayLabel = dayRangeLabel(stageDays(stage), stageNextDays(stage));
            return `<tr><td class="stage">${esc(stage)}${dayLabel ? `<div class="small muted" style="text-transform:none; font-weight:400; margin-top:4px">${esc(dayLabel)}</div>` : ''}${notInSr(stage) ? '<div class="small err" style="text-transform:none; font-weight:400; margin-top:4px">Not in SR\'s crop stages: delete or keep its actions; no new ones</div>' : ''}</td>${cells}<td class="status st-${status.replace(' ', '')}">${status}</td></tr>`;
        }).join('')}</tbody></table>`;
    }
    $('mxTable').addEventListener('click', e => {
        const c = e.target.closest('.cell[data-stage]');
        if (c) openActionModal(c.dataset.stage, c.dataset.ind);
    });

    // ================= action modal =================
    let am = null;
    function openActionModal(stage, ind) {
        const blank = () => ({ title: '', desc: '', planTypeId: '', files: [] });
        const cell = cellOf(stage, ind);
        am = { stage, ind, drafts: { CRITICAL: blank(), SUBOPTIMAL: blank() } };
        am.tab = !cell.critical || cell.suboptimal ? 'CRITICAL' : 'SUBOPTIMAL';
        $('amStage').textContent = stage;
        $('amModel').textContent = INDICATORS.find(i => i.id === ind).label;
        $('amMsg').textContent = '';
        show($('actionModal'), true);
        showTab();
    }
    function saveDraft() {
        if (!am) return;
        Object.assign(am.drafts[am.tab], { title: $('amTitle').value, desc: $('amDesc').value, planTypeId: $('amPlanType').value });
    }
    function fieldsTable(pt) {
        const a = attrs(pt);
        if (!a.length) return '<span class="muted small">This plan type has no custom fields.</span>';
        return `<table class="fields"><thead><tr><th>Custom Field</th><th>Data type</th><th>Required</th></tr></thead><tbody>${a.map(f => `<tr><td>${esc(f.label)}</td><td>${esc(f.type)}</td><td>${f.validation && f.validation.required ? 'Yes' : 'No'}</td></tr>`).join('')}</tbody></table>`;
    }
    function showTab() {
        document.querySelectorAll('.seg button').forEach(b => b.classList.toggle('active', b.dataset.status === am.tab));
        const st = STATUSES.find(s => s.id === am.tab);
        const existing = cellOf(am.stage, am.ind)[st.key];
        show($('amExisting'), !!existing);
        show($('amForm'), !existing);
        if (existing) {
            const planId = existing.planId != null ? existing.planId : existing.id;
            const pt = (planTypes || []).find(p => p.id === existing.planTypeId);
            $('amExisting').innerHTML = `<div class="note">Already configured (plan #${esc(planId)}).</div>
        <div class="field"><label class="field-label">Title</label><div id="amSavedTitle">${esc(existing.title || existing.name || '')}</div></div>
        <div class="field"><label class="field-label">Description</label><div id="amSavedDesc"><span class="small muted">Loading…</span></div></div>
        <div class="field"><label class="field-label">Images</label><div class="thumbs" id="amSavedImages"><span class="small muted">Loading…</span></div></div>
        <div class="field"><label class="field-label">Action plan type</label><div>${esc(existing.planTypeName || (pt && pt.name) || existing.planTypeId)}</div></div>
        <div class="section">Custom Fields</div>${pt ? fieldsTable(pt) : '<span class="muted small">Plan type not found in the active list.</span>'}`;
            loadSavedPlan(planId, am.tab);
        } else {
            const d = am.drafts[am.tab];
            $('amTitle').value = d.title; $('amDesc').value = d.desc;
            renderDraftImages();
            const act = activePlanTypes();
            $('amPlanType').innerHTML = act.length
                ? '<option value="">Select…</option>' + act.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')
                : '<option value="">No action plan type yet: create one</option>';
            $('amPlanType').value = act.some(p => String(p.id) === d.planTypeId) ? d.planTypeId : (act.length === 1 ? String(act[0].id) : '');
            renderAmFields();
        }
        updateSaveLabel();
    }

    // ── images ──
    function renderDraftImages() {
        const files = am.drafts[am.tab].files;
        $('amImages').innerHTML = files.map((f, i) => `<div class="thumb" title="${esc(f.file.name)}"><img src="${f.url}" alt=""><button data-rmimg="${i}" title="Remove">&times;</button></div>`).join('');
    }
    $('amAddImg').onclick = () => { $('amFile').value = ''; $('amFile').click(); };
    $('amFile').addEventListener('change', () => {
        const files = am.drafts[am.tab].files;
        for (const f of $('amFile').files) {
            if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { toast(`${f.name}: only JPG / PNG / WEBP images`); continue; }
            if (f.size > MAX_IMAGE_BYTES) { toast(`${f.name}: larger than 10 MB`); continue; }
            if (files.length >= MAX_IMAGES) { toast(`At most ${MAX_IMAGES} images`); break; }
            files.push({ file: f, url: URL.createObjectURL(f) });
        }
        renderDraftImages();
    });
    $('amImages').addEventListener('click', e => {
        const i = e.target.dataset.rmimg; if (i == null) return;
        const [f] = am.drafts[am.tab].files.splice(Number(i), 1);
        URL.revokeObjectURL(f.url);
        renderDraftImages();
    });

    async function loadSavedPlan(planId, tab) {
        const still = () => am && am.tab === tab && $('amSavedDesc');
        try {
            const { data } = await api('GET', `api/health-actions/plans/${planId}`);
            if (!still()) return;
            const plan = (data && data.plan) || data || {};
            if (plan.name) $('amSavedTitle').textContent = plan.name;
            $('amSavedDesc').textContent = plan.description || '—';
            showSavedImages(plan);
        } catch (e) {
            if (!still()) return;
            $('amSavedDesc').innerHTML = `<span class="small muted">Could not load the action: ${esc(e.message)}</span>`;
            $('amSavedImages').innerHTML = '<span class="small muted">—</span>';
        }
    }
    async function showSavedImages(plan) {
        const imgs = (((plan.data || {}).information || {}).imageMultiplehldr || []).filter(i => i && i.active !== false);
        if (!imgs.length) { $('amSavedImages').innerHTML = '<span class="small muted">None</span>'; return; }
        $('amSavedImages').innerHTML = imgs.map((_, i) => `<div class="thumb" id="saved${i}"></div>`).join('');
        imgs.forEach((img, i) => loadThumb(img, 'saved' + i, 'plan'));
    }
    async function loadThumb(img, elId, feature) {
        try {
            const q = new URLSearchParams({ fileName: img.originalFileName, feature: img.feature || feature, identifier: img.identifier });
            const { data } = await api('GET', `api/attachment?${q}`, { service: 'gallery' });
            const el = $(elId);
            if (el && data && data.accessUrl) {
                el.innerHTML = `<a href="${esc(data.accessUrl)}" target="_blank" rel="noopener"><img src="${esc(data.accessUrl)}" alt="${esc(img.originalFileName)}"></a>`;
            }
        } catch (e) { const el = $(elId); if (el) el.title = 'Could not load: ' + e.message; }
    }

    // Same as the web app: ask the gallery for signed upload URLs, PUT each file, then reference them on the plan
    async function uploadImages(files, feature = 'plan', imageType = 'configured') {
        const today = new Date().toISOString().slice(0, 10);
        const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
            const r = crypto.getRandomValues(new Uint8Array(1))[0] % 16;
            return (c === 'x' ? r : (r & 3) | 8).toString(16);
        }));
        const metaData = files.map(({ file }, i) => {
            const dot = file.name.lastIndexOf('.');
            const base = (dot > 0 ? file.name.slice(0, dot) : file.name).replace(/[^\w\- ()]/g, '_');
            const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : file.type.split('/')[1];
            return {
                originalFileName: `${base}${Date.now() + i}.${ext}`, size: file.size, contentType: file.type,
                capturedDate: today, identifier: uuid(), feature, active: true, imageType, channel: 'web'
            };
        });
        const { data } = await api('POST', 'api/attachment', { service: 'gallery', body: { companyName: session.tenant, metaData } });
        const signed = (data && data.metaData) || [];
        const saved = [];
        for (let i = 0; i < metaData.length; i++) {
            const meta = metaData[i];
            const s = signed.find(x => x.identifier === meta.identifier) || signed[i];
            if (!s || !s.accessUrl) throw new Error('The gallery gave no upload URL for ' + files[i].file.name);
            const r = await fetch(`${API}/upload?url=` + encodeURIComponent(s.accessUrl),
                { method: 'PUT', headers: { 'Content-Type': meta.contentType }, body: files[i].file });
            if (!r.ok) throw new Error(`${files[i].file.name}: ${(await r.json().catch(() => ({}))).message || 'upload failed'}`);
            const item = Object.assign({}, meta, s, { active: true });
            delete item.accessUrl; delete item.thumbnailsUrl;
            saved.push(item);
        }
        return saved;
    }

    function renderAmFields() {
        const pt = (planTypes || []).find(p => String(p.id) === $('amPlanType').value);
        $('amFields').innerHTML = pt ? fieldsTable(pt) : '<span class="muted small">Pick an action plan type to see its fields.</span>';
    }
    function pendingSaves() {
        saveDraft();
        const cell = cellOf(am.stage, am.ind);
        return STATUSES.filter(s => !cell[s.key]).map(s => ({ s, d: am.drafts[s.id] }))
            .filter(({ d }) => d.title.trim() || d.desc.trim() || d.files.length);
    }
    function updateSaveLabel() {
        const cell = cellOf(am.stage, am.ind);
        show($('amSave'), !STATUSES.every(s => cell[s.key]));
    }
    document.querySelectorAll('.seg button').forEach(b => {
        b.onclick = () => { saveDraft(); am.tab = b.dataset.status; showTab(); };
    });
    $('amPlanType').addEventListener('change', renderAmFields);
    $('amNewPt').onclick = () => {
        saveDraft();
        openPtModal(pt => { am.drafts[am.tab].planTypeId = String(pt.id); showTab(); });
    };

    // Creates one recommended action (ACTION plan) of the open variety
    async function createActionPlan({ stage, ind, status, title, desc, pt, files, progress }) {
        const dto = {
            name: title.trim(), description: desc.trim(), planTypeId: pt.id, planTypeName: pt.name,
            varieties: [variety.id], schedule: { type: 'Unscheduled' },
            data: { conditionData: { healthAction: { gddCropStageName: stage, healthIndicator: ind, healthIndicatorStatus: status } } }
        };
        if (files && files.length) {
            if (progress) progress('upload');
            const imgs = await uploadImages(files.map(file => ({ file })));
            dto.images = {};
            imgs.forEach(i => { dto.images[i.originalFileName] = IMAGE_HOLDER; });
            dto.data.information = { imageMultiplehldr: imgs };
        }
        const form = new FormData();
        form.append('dto', new Blob([JSON.stringify(dto)], { type: 'application/json' }));
        // The endpoint requires an "images" part; the files themselves already went to the gallery above.
        form.append('images', new Blob([], { type: 'application/octet-stream' }), 'none');
        if (progress) progress('save');
        return (await api('POST', 'api/plans', { form })).data;
    }

    $('amSave').onclick = async () => {
        const todo = pendingSaves();
        const msg = (m, cls) => { $('amMsg').innerHTML = `<span class="${cls || 'err'}">${m}</span>`; };
        if (!todo.length) return msg('Fill the title and description of the Critical and / or Sub-Optimal action.');
        if (notInSr(am.stage)) return msg(esc(`"${am.stage}" is not one of SR's crop stages: no new actions can be added to it.`));
        for (const { s, d } of todo) {
            const miss = [!d.title.trim() && 'title', !d.desc.trim() && 'description', !d.planTypeId && 'action plan type'].filter(Boolean);
            if (miss.length) { am.tab = s.id; showTab(); return msg(esc(`${s.label}: missing ${miss.join(', ')}`)); }
        }
        if (isProd() && !confirm(`Create ${todo.length} action(s) for ${variety.name} / ${am.stage} in PRODUCTION (${session.tenant})?`)) return;
        $('amSave').disabled = true;
        const done = [], failed = [];
        for (const { s, d } of todo) {
            const pt = planTypes.find(p => String(p.id) === d.planTypeId);
            try {
                await createActionPlan({
                    stage: am.stage, ind: am.ind, status: s.id, title: d.title, desc: d.desc, pt,
                    files: d.files.map(f => f.file),
                    progress: step => msg(step === 'upload' ? `Uploading ${d.files.length} image(s) for ${s.label}…` : `Saving ${s.label}…`, 'muted')
                });
                done.push(s.label);
                d.files.forEach(f => URL.revokeObjectURL(f.url));
                am.drafts[s.id] = { title: '', desc: '', planTypeId: '', files: [] };
            } catch (e) {
                failed.push(`${s.label}: ${e.status === 409 ? 'an active action already exists for this stage, metric and status' : e.message}`);
            }
        }
        $('amSave').disabled = false;
        await reloadMatrix();
        if (failed.length) {
            showTab();
            msg(esc(failed.join(' · ')) + (done.length ? ` <span class="ok">(${esc(done.join(', '))} saved)</span>` : ''));
        } else {
            show($('actionModal'), false);
            toast(`${done.join(' and ')} action saved for ${am.stage}`);
        }
    };

    // ================= bulk create =================
    let bulk = { rows: [], images: new Map() };

    function parseTable(text) {
        text = String(text || '').replace(/^\uFEFF/, '');
        const first = text.split(/\r?\n/, 1)[0] || '';
        const sep = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
        const rows = []; let row = [], cell = '', q = false;
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (q) {
                if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
                else if (c === '"') q = false;
                else cell += c;
            } else if (c === '"' && cell === '') q = true;
            else if (c === sep) { row.push(cell); cell = ''; }
            else if (c === '\n' || c === '\r') {
                if (c === '\r' && text[i + 1] === '\n') i++;
                row.push(cell); rows.push(row); row = []; cell = '';
            } else cell += c;
        }
        if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
        return rows.map(r => r.map(c => c.trim())).filter(r => r.some(Boolean));
    }
    const normInd = v => {
        const k = String(v || '').toLowerCase().replace(/[^a-z]/g, '');
        if (!k) return null;
        if (k.startsWith('germ')) return 'GERMINATION';
        if (k.includes('vigo')) return 'VIGOR';
        if (k.includes('water')) return 'WATER_STATUS';
        if (k.includes('nutri')) return 'NUTRITION';
        return null;
    };
    const normStatus = v => {
        const k = String(v || '').toLowerCase().replace(/[^a-z]/g, '');
        return k.startsWith('crit') ? 'CRITICAL' : k.startsWith('sub') ? 'SUBOPTIMAL' : null;
    };
    const COLS = { stage: /stage/, ind: /indicator|metric|model/, status: /status/, title: /title|name/, desc: /desc/, images: /^images?$|photo|image file/, planType: /plan ?type|form/ };

    function readBulkRows() {
        const table = parseTable($('bkText').value);
        if (!table.length) return [];
        const head = table[0].map(h => h.toLowerCase());
        const hasHead = head.some(h => /stage/.test(h)) && head.some(h => /title|plan ?type|indicator/.test(h));
        const idx = {};
        Object.keys(COLS).forEach((k, i) => {
            idx[k] = hasHead ? head.findIndex(h => COLS[k].test(h) && !(k === 'title' && /stage|plan ?type/.test(h)) && !(k === 'images' && /idea/.test(h))) : i;
        });
        const knownStages = stages();
        const seen = new Set();
        return table.slice(hasHead ? 1 : 0).map((r, n) => {
            const get = k => (idx[k] >= 0 ? r[idx[k]] || '' : '');
            const row = {
                line: n + (hasHead ? 2 : 1), stage: get('stage').replace(/\s+/g, ' '),
                ind: normInd(get('ind')), indRaw: get('ind'),
                status: normStatus(get('status')), statusRaw: get('status'),
                title: get('title'), desc: get('desc'),
                imageNames: get('images').split(/[;|]/).map(x => x.trim()).filter(Boolean),
                planTypeRaw: get('planType').trim()
            };
            const known = knownStages.find(x => key(x) === key(row.stage));
            if (known) row.stage = known;
            const err = m => Object.assign(row, { state: 'err', note: m });
            if (!row.stage) return err('Stage is empty');
            if (!srStages.names) return err(NO_SR_MAPPING);
            if (!isSrStage(row.stage)) return err(`"${row.stage}" is not one of SR's crop stages`);
            if (!row.ind) return err(`Unknown indicator "${row.indRaw}"`);
            if (!row.status) return err(`Unknown status "${row.statusRaw}"`);
            if (!row.title && !row.desc) return Object.assign(row, { state: 'skip', note: 'No title: skipped' });
            if (!row.title || !row.desc) return err(row.title ? 'Description is empty' : 'Title is empty');
            if (row.planTypeRaw) {
                const raw = key(row.planTypeRaw);
                const pts = (planTypes || []).filter(p => key(p.name) === raw || String(p.id) === row.planTypeRaw);
                row.pt = pts.find(p => !p.isArchived) || pts[0];
                if (!row.pt) return err(`Unknown plan type "${row.planTypeRaw}"`);
                if (row.pt.isArchived) return err(`Plan type "${row.pt.name}" is archived`);
            } else {
                row.pt = (planTypes || []).find(p => String(p.id) === $('bkPlanType').value);
                if (!row.pt) return err('No plan type: fill the Plan Type column or choose a default plan type');
            }
            const k = key(row.stage) + '|' + row.ind + '|' + row.status;
            if (seen.has(k)) return err('Same stage, indicator and status as an earlier row');
            seen.add(k);
            const st = STATUSES.find(s => s.id === row.status);
            if (cellOf(row.stage, row.ind)[st.key]) return Object.assign(row, { state: 'skip', note: 'Already set: skipped' });
            const missing = row.imageNames.filter(nm => !bulk.images.has(nm.toLowerCase()));
            if (missing.length) return err('Photo not chosen: ' + missing.join(', '));
            if (row.imageNames.length > MAX_IMAGES) return err(`At most ${MAX_IMAGES} photos`);
            return Object.assign(row, { state: 'ready', note: 'Ready' });
        });
    }

    function renderBulkPreview() {
        bulk.rows = readBulkRows();
        const n = s => bulk.rows.filter(r => r.state === s).length;
        if (!bulk.rows.length) { $('bkPreview').innerHTML = ''; $('bkMsg').textContent = ''; $('bkCreate').disabled = true; return; }
        $('bkMsg').innerHTML = `<span class="ok">${n('ready')} ready</span> · <span class="muted">${n('skip')} skipped</span>${n('err') ? ` · <span class="err">${n('err')} with errors (not created)</span>` : ''}${n('done') ? ` · <span class="ok">${n('done')} created</span>` : ''}`;
        $('bkCreate').disabled = !n('ready');
        $('bkCreate').textContent = n('ready') ? `Create ${n('ready')} action${n('ready') > 1 ? 's' : ''}` : 'Create';
        $('bkPreview').innerHTML = `<table class="bulk"><thead><tr><th>#</th><th>Stage</th><th>Indicator</th><th>Status</th><th>Plan type</th><th>Title</th><th>Description</th><th>Photos</th><th>Result</th></tr></thead><tbody>${bulk.rows.map(r => `<tr><td>${r.line}</td><td>${esc(r.stage)}</td><td>${esc(r.ind ? IND_LABEL(r.ind) : r.indRaw)}</td>
        <td>${esc(r.status ? statusLabel(r.status) : r.statusRaw)}</td><td>${esc(r.pt ? r.pt.name : r.planTypeRaw)}</td><td>${esc(r.title)}</td><td>${esc(r.desc)}</td>
        <td>${esc(r.imageNames.join(', '))}</td><td class="r-${r.state}">${esc(r.note)}</td></tr>`).join('')}</tbody></table>`;
    }

    // ================= delete all actions of the variety =================
    function matrixPlans() {
        const out = [];
        (matrix.stages || []).forEach(r => (r.cells || []).forEach(c => STATUSES.forEach(st => {
            const p = c[st.key]; if (!p) return;
            const id = p.planId != null ? p.planId : p.id;
            if (id != null && !out.some(x => x.id === id)) {
                out.push({ id, title: p.title || p.name || '', stage: stageName(r), ind: c.healthIndicator, status: st.label });
            }
        })));
        return out;
    }
    $('delAllBtn').onclick = async () => {
        const plans = matrixPlans();
        if (!plans.length) { toast('This variety has no actions to delete'); return; }
        const where = isProd() ? `PRODUCTION (${session.tenant})` : `${envLabel(session.env)} (${session.tenant})`;
        if (!confirm(`Delete all ${plans.length} action(s) of ${variety.name} (variety ${variety.id}) in ${where}?\n\nOpen tasks of these actions are deleted too. Actions that already have filled tasks are kept. This cannot be undone here.`)) return;
        if (isProd() && prompt(`Type the variety id ${variety.id} to confirm the delete in PRODUCTION`) !== String(variety.id)) { toast('Not deleted'); return; }
        const btn = $('delAllBtn'); btn.disabled = true;
        let deleted = 0; const kept = [], failed = [];
        for (let i = 0; i < plans.length; i++) {
            const p = plans[i];
            btn.textContent = `Deleting ${i + 1} / ${plans.length}…`;
            try {
                const { data } = await api('DELETE', `api/plans/bulk?ids=${p.id}`);
                if (data && Number(data.nonDeletable) > 0) kept.push(p); else deleted++;
            } catch (e) { failed.push(`${p.title || 'plan ' + p.id}: ${e.message}`); }
        }
        btn.disabled = false; btn.textContent = 'Delete all actions';
        await reloadMatrix();
        let msg = `${variety.name}: ${deleted} deleted`;
        if (kept.length) msg += ` · ${kept.length} kept (already filled)`;
        if (failed.length) msg += ` · ${failed.length} failed`;
        toast(msg);
        if (kept.length || failed.length) {
            alert(msg + '\n\n' + [
                ...kept.map(p => `Kept (has filled tasks): ${p.stage} / ${p.ind} / ${p.status} - ${p.title} (plan ${p.id})`),
                ...failed
            ].join('\n'));
        }
    };

    $('bulkBtn').onclick = async () => {
        await loadPlanTypes().catch(() => null);
        bulk = { rows: [], images: new Map() };
        $('bkVariety').textContent = `${variety.name} (${variety.cropName})`;
        const act = activePlanTypes();
        $('bkPlanType').innerHTML = act.length
            ? '<option value="">Select…</option>' + act.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')
            : '<option value="">No action plan type yet: create one first</option>';
        $('bkPlanType').value = act.length === 1 ? String(act[0].id) : '';
        $('bkText').value = ''; $('bkCsvName').textContent = ''; $('bkImgInfo').textContent = '';
        renderBulkPreview();
        show($('bulkModal'), true);
    };
    $('bkPlanType').addEventListener('change', renderBulkPreview);
    $('bkText').addEventListener('input', () => { clearTimeout(bulk.t); bulk.t = setTimeout(renderBulkPreview, 250); });
    $('bkPickCsv').onclick = () => { $('bkCsv').value = ''; $('bkCsv').click(); };
    $('bkCsv').addEventListener('change', async () => {
        const f = $('bkCsv').files[0]; if (!f) return;
        let name = f.name;
        if (/\.xlsx$/i.test(f.name)) {
            try {
                const res = await fetch(`${API}/xlsx`, { method: 'POST', body: f });
                const sheets = await res.json();
                if (!res.ok) throw new Error(sheets.message || 'Could not read the Excel');
                const sh = sheets.find(x => /^actions$/i.test(x.name)) || sheets.find(x => !x.hidden) || sheets[0];
                const cell = v => /[\t\n\r"]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v;
                $('bkText').value = sh.rows.filter(r => r.some(v => String(v).trim())).map(r => r.map(cell).join('\t')).join('\n');
                name = `${f.name} · sheet "${sh.name}"`;
            } catch (e) { toast(f.name + ': ' + e.message); return; }
        } else {
            $('bkText').value = await f.text();
        }
        $('bkCsvName').textContent = name;
        renderBulkPreview();
    });
    $('bkPickImg').onclick = () => { $('bkImg').value = ''; $('bkImg').click(); };
    $('bkImg').addEventListener('change', () => {
        for (const f of $('bkImg').files) {
            if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { toast(`${f.name}: only JPG / PNG / WEBP images`); continue; }
            if (f.size > MAX_IMAGE_BYTES) { toast(`${f.name}: larger than 10 MB`); continue; }
            bulk.images.set(f.name.toLowerCase(), f);
        }
        $('bkImgInfo').textContent = bulk.images.size ? `${bulk.images.size} photo(s) chosen` : '';
        renderBulkPreview();
    });

    // Excel template: every unset stage × indicator × status of this variety, with a Plan Type dropdown
    $('bkTemplate').onclick = async () => {
        await loadPlanTypes().catch(() => null);
        const act = activePlanTypes();
        const rows = [['Stage', 'Indicator', 'Status', 'Plan Type', 'Title', 'Description', 'Images']];
        const srList = srStages.names || [];
        if (!srList.length) { toast(NO_SR_MAPPING); return; }
        srList.forEach(stage => INDICATORS.forEach(ind => STATUSES.forEach(st => {
            if (!cellOf(stage, ind.id)[st.key]) rows.push([stage, ind.label, st.label, '', '', '', '']);
        })));
        const master = [['Plan Type', 'Id', 'Description', 'Form fields (type, required)']].concat(act.map(p => [
            p.name, String(p.id), p.description || '',
            attrs(p).map(a => `${a.label} (${a.type}${a.validation && a.validation.required ? ', required' : ''})`).join('; ')
        ]));
        const spec = {
            sheets: [
                { name: 'Actions', rows, widths: [24, 20, 13, 32, 30, 50, 30] },
                { name: 'Plan Types', rows: master, widths: [32, 10, 40, 70] }
            ],
            lists: [{ sheet: 'Actions', col: 3, source: `'Plan Types'!$A$2:$A$${Math.max(act.length + 1, 2)}` }]
        };
        try {
            const res = await fetch(`${API}/xlsx-build`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(spec)
            });
            if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || 'Could not build the Excel');
            const a = document.createElement('a');
            a.href = URL.createObjectURL(await res.blob());
            a.download = `${variety.name.replace(/[^\w-]+/g, '_')}_actions.xlsx`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            if (!act.length) toast('No active action plan type yet: the Plan Type dropdown is empty');
        } catch (e) { toast(e.message); }
    };

    $('bkCreate').onclick = async () => {
        const todo = bulk.rows.filter(r => r.state === 'ready');
        if (!todo.length) return;
        if (isProd() && !confirm(`Create ${todo.length} action(s) for ${variety.name} in PRODUCTION (${session.tenant})?`)) return;
        $('bkCreate').disabled = true; $('bkText').disabled = true;
        const cellEl = r => $('bkPreview').querySelectorAll('tbody tr')[bulk.rows.indexOf(r)].lastElementChild;
        const set = (r, state, note) => { r.state = state; r.note = note; const c = cellEl(r); c.className = 'r-' + state; c.textContent = note; };
        let done = 0;
        for (const r of todo) {
            try {
                await createActionPlan({
                    stage: r.stage, ind: r.ind, status: r.status, title: r.title, desc: r.desc, pt: r.pt,
                    files: r.imageNames.map(nm => bulk.images.get(nm.toLowerCase())),
                    progress: step => set(r, 'ready', step === 'upload' ? 'Uploading photos…' : 'Saving…')
                });
                set(r, 'done', 'Created'); done++;
            } catch (e) {
                set(r, 'err', e.status === 409 ? 'Already exists (active action for this stage, indicator and status)' : e.message);
            }
            $('bkMsg').innerHTML = `<span class="muted">${todo.indexOf(r) + 1} / ${todo.length} done…</span>`;
        }
        $('bkText').disabled = false;
        const failed = todo.length - done;
        $('bkMsg').innerHTML = `<span class="ok">${done} created</span>${failed ? ` · <span class="err">${failed} failed (see Result)</span>` : ''}`;
        $('bkCreate').textContent = 'Create'; $('bkCreate').disabled = true;
        toast(`${done} action(s) created for ${variety.name}`);
        await reloadMatrix();
    };

    // ================= modals =================
    document.querySelectorAll('.backdrop').forEach(m => m.addEventListener('click', e => {
        if (e.target === m || (e.target.closest && e.target.closest('[data-close]'))) m.classList.add('afc-hidden');
    }));
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') document.querySelectorAll('.backdrop:not(.afc-hidden)').forEach(m => m.classList.add('afc-hidden'));
    });

    // ================= start =================
    $('login-btn').onclick = doLogin;
    $('env').addEventListener('change', fillTenantList);
    ['tenant', 'username', 'password'].forEach(id => $(id).addEventListener('keydown', e => {
        if (e.key === 'Enter') doLogin();
    }));

    (async function start() {
        await loadEnvironments();
        // Admin gating runs first (action_feedback_config_bridge.js); it clears any saved session for
        // a non-admin, so loadSession() then finds nothing.
        session = loadSession();
        session ? showApp() : showLogin();
    })();
})();
