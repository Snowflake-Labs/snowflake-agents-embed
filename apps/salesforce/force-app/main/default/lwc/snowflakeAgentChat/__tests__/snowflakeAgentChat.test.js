import { createElement } from 'lwc';
import SnowflakeAgentChat from 'c/snowflakeAgentChat';
import { BRIDGE_SOURCE } from '../util';
import getConfig from '@salesforce/apex/SnowflakeAgentsController.getConfig';
import getJwt from '@salesforce/apex/SnowflakeAgentsController.getJwt';
import { updateRecord, createRecord } from 'lightning/uiRecordApi';
import { NavigationMixin } from 'lightning/navigation';

jest.mock('@salesforce/apex/SnowflakeAgentsController.getConfig', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/SnowflakeAgentsController.getJwt', () => ({ default: jest.fn() }), { virtual: true });

const VF = 'https://org--c.vf.force.com';
const CONFIG = { visualforceOrigin: VF, lightningOrigin: 'https://org.lightning.force.com', edgeBase: 'https://edge.example.com', userName: 'Ada', locale: 'en_US', defaultAgentFqn: 'D.S.A' };
const flush = () => new Promise((r) => setTimeout(r, 0));

async function mount(props = {}) {
    getConfig.mockResolvedValue(CONFIG);
    const el = createElement('c-snowflake-agent-chat', { is: SnowflakeAgentChat });
    Object.assign(el, { recordId: '001000000000001AAA', objectApiName: 'Account', contextFields: 'Name,Industry', ...props });
    document.body.appendChild(el);
    await flush();
    const iframe = el.shadowRoot.querySelector('iframe');
    const posted = [];
    const fakeWin = { postMessage: (m, o) => posted.push({ m, o }) };
    Object.defineProperty(iframe, 'contentWindow', { value: fakeWin, configurable: true });
    return { el, iframe, fakeWin, posted };
}

function dispatch(source, origin, data) {
    const ev = new MessageEvent('message', { data, origin });
    Object.defineProperty(ev, 'source', { value: source });
    window.dispatchEvent(ev);
}

describe('c-snowflake-agent-chat', () => {
    afterEach(() => {
        while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
        jest.clearAllMocks();
    });

    it('renders the VF iframe with lex and edge params', async () => {
        const { iframe } = await mount();
        const u = new URL(iframe.src);
        expect(u.origin).toBe(VF);
        expect(u.pathname).toBe('/apex/SnowflakeAgents');
        expect(u.searchParams.get('lex')).toBe(CONFIG.lightningOrigin);
        expect(u.searchParams.get('edge')).toBe(CONFIG.edgeBase);
    });

    it('shows an error when config fails', async () => {
        getConfig.mockRejectedValue({ body: { message: 'not configured' } });
        const el = createElement('c-snowflake-agent-chat', { is: SnowflakeAgentChat });
        document.body.appendChild(el);
        await flush();
        expect(el.shadowRoot.querySelector('[role=alert]').textContent).toBe('not configured');
    });

    it('answers init from the trusted frame only', async () => {
        const { fakeWin, posted } = await mount({ allowWriteback: true, writebackKinds: 'openUrl,bogus' });
        dispatch({}, VF, { src: BRIDGE_SOURCE, id: 'x', type: 'init' });
        dispatch(fakeWin, 'https://evil.example', { src: BRIDGE_SOURCE, id: 'y', type: 'init' });
        expect(posted).toHaveLength(0);
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '1', type: 'init' });
        await flush();
        expect(posted).toHaveLength(1);
        expect(posted[0].o).toBe(VF);
        const { ok, data } = posted[0].m;
        expect(ok).toBe(true);
        expect(data.context.objectApiName).toBe('Account');
        expect(data.settings).toEqual({ agentFqn: 'D.S.A', allowWriteback: true, writebackKinds: ['openUrl'] });
        expect(data.user).toEqual({ name: 'Ada', locale: 'en_US' });
    });

    it('returns the JWT', async () => {
        getJwt.mockResolvedValue({ jwt: 'a.b.c', expiresIn: 900 });
        const { fakeWin, posted } = await mount();
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '2', type: 'getJwt' });
        await flush();
        expect(posted[0].m).toEqual({ src: BRIDGE_SOURCE, id: '2', ok: true, data: { jwt: 'a.b.c', expiresIn: 900 } });
    });

    it('reports a getJwt failure', async () => {
        getJwt.mockRejectedValue({ body: { message: 'no federation id' } });
        const { fakeWin, posted } = await mount();
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '3', type: 'getJwt' });
        await flush();
        expect(posted[0].m.ok).toBe(false);
        expect(posted[0].m.error).toBe('no federation id');
    });

    it('rejects actions when write-back is off', async () => {
        const { fakeWin, posted } = await mount({ allowWriteback: false, writebackKinds: 'updateField' });
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '4', type: 'action', action: { action: 'updateField', recordId: '001000000000001AAA', field: 'Name', value: 'x' } });
        await flush();
        expect(posted[0].m.ok).toBe(false);
        expect(updateRecord).not.toHaveBeenCalled();
    });

    it('updates a field on the current record only, within contextFields', async () => {
        const { fakeWin, posted } = await mount({ allowWriteback: true, writebackKinds: 'updateField' });
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '5', type: 'action', action: { action: 'updateField', recordId: '001000000000001AAA', field: 'Industry', value: 'Tech' } });
        await flush();
        expect(updateRecord).toHaveBeenCalledWith({ fields: { Id: '001000000000001AAA', Industry: 'Tech' } });
        expect(posted[0].m.ok).toBe(true);
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '6', type: 'action', action: { action: 'updateField', recordId: '001000000000002AAA', field: 'Industry', value: 'x' } });
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '7', type: 'action', action: { action: 'updateField', recordId: '001000000000001AAA', field: 'Phone', value: 'x' } });
        await flush();
        expect(updateRecord).toHaveBeenCalledTimes(1);
        expect(posted[1].m.ok).toBe(false);
        expect(posted[2].m.ok).toBe(false);
    });

    it('creates a task and navigates', async () => {
        const { el, fakeWin, posted } = await mount({ allowWriteback: true, writebackKinds: 'createTask,navigateToRecord,openUrl' });
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '8', type: 'action', action: { action: 'createTask', subject: 'Call', whatId: '001000000000001AAA', dueDate: '2026-12-01' } });
        await flush();
        expect(createRecord).toHaveBeenCalledWith({ apiName: 'Task', fields: { Subject: 'Call', ActivityDate: '2026-12-01', WhatId: '001000000000001AAA' } });
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '9', type: 'action', action: { action: 'navigateToRecord', recordId: '001000000000003AAA' } });
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '10', type: 'action', action: { action: 'openUrl', url: 'http://insecure.example' } });
        await flush();
        expect(posted.find((p) => p.m.id === '9').m.ok).toBe(true);
        expect(posted.find((p) => p.m.id === '10').m.ok).toBe(false);
        expect(NavigationMixin.Navigate).toBeDefined();
        expect(el).toBeTruthy();
    });

    it('rejects unknown request types', async () => {
        const { fakeWin, posted } = await mount();
        dispatch(fakeWin, VF, { src: BRIDGE_SOURCE, id: '11', type: 'nope' });
        await flush();
        expect(posted[0].m.ok).toBe(false);
    });
});
