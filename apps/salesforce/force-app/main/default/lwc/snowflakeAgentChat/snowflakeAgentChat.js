import { LightningElement, api, wire } from 'lwc';
import { NavigationMixin } from 'lightning/navigation';
import { getRecord, updateRecord, createRecord, notifyRecordUpdateAvailable } from 'lightning/uiRecordApi';
import getConfig from '@salesforce/apex/SnowflakeAgentsController.getConfig';
import getJwt from '@salesforce/apex/SnowflakeAgentsController.getJwt';
import {
    parseList, isTrustedMessage, flattenFields, qualifyFields, unqualify, reply, errorMessage
} from './util';

const KINDS = ['navigateToRecord', 'navigateToList', 'openUrl', 'updateField', 'createTask'];

export default class SnowflakeAgentChat extends NavigationMixin(LightningElement) {
    @api recordId;
    @api objectApiName;
    @api agentFqn;
    @api contextFields;
    @api allowWriteback = false;
    @api writebackKinds;
    @api height = 640;

    config;
    error;
    record;
    listening = false;

    @wire(getRecord, { recordId: '$recordId', fields: '$wireFields' })
    wiredRecord({ data }) {
        if (data) this.record = data;
    }

    get wireFields() {
        if (!this.recordId || !this.objectApiName) return undefined;
        const names = parseList(this.contextFields);
        return names.length ? qualifyFields(this.objectApiName, names) : undefined;
    }

    get shellStyle() {
        const h = Number(this.height);
        return `height:${Number.isFinite(h) && h >= 240 ? h : 640}px`;
    }

    get src() {
        if (!this.config) return undefined;
        const q = new URLSearchParams({ lex: this.config.lightningOrigin, edge: this.config.edgeBase });
        return `${this.config.visualforceOrigin}/apex/SnowflakeAgents?${q.toString()}`;
    }

    connectedCallback() {
        this.onMessage = (ev) => this.handleMessage(ev);
        window.addEventListener('message', this.onMessage);
        this.listening = true;
        getConfig()
            .then((c) => { this.config = c; })
            .catch((e) => { this.error = errorMessage(e); });
    }

    disconnectedCallback() {
        if (this.listening) window.removeEventListener('message', this.onMessage);
        this.listening = false;
    }

    get iframeWindow() {
        const f = this.template.querySelector('iframe');
        return f ? f.contentWindow : null;
    }

    handleLoad() { /* the SPA initiates every exchange */ }

    async handleMessage(ev) {
        if (!this.config || !isTrustedMessage(ev, this.config.visualforceOrigin, this.iframeWindow)) return;
        const { id, type } = ev.data;
        const respond = (ok, payload) => ev.source.postMessage(reply(id, ok, payload), this.config.visualforceOrigin);
        try {
            if (type === 'init') respond(true, this.buildInit());
            else if (type === 'getJwt') respond(true, await getJwt());
            else if (type === 'action') respond(true, await this.runAction(ev.data.action));
            else respond(false, `Unknown request "${String(type).slice(0, 40)}".`);
        } catch (e) {
            respond(false, errorMessage(e));
        }
    }

    get allowedKinds() {
        if (!this.allowWriteback) return [];
        const set = parseList(this.writebackKinds);
        return KINDS.filter((k) => set.includes(k));
    }

    buildInit() {
        const names = parseList(this.contextFields).map(unqualify);
        const context = this.recordId && this.objectApiName
            ? {
                objectApiName: this.objectApiName,
                recordId: this.recordId,
                recordName: this.record && this.record.fields && this.record.fields.Name
                    ? this.record.fields.Name.value : undefined,
                fields: this.record ? flattenFields(this.record.fields, names) : {}
            }
            : null;
        return {
            context,
            user: { name: this.config.userName, locale: this.config.locale },
            settings: {
                agentFqn: this.agentFqn || this.config.defaultAgentFqn || undefined,
                allowWriteback: !!this.allowWriteback,
                writebackKinds: this.allowedKinds
            }
        };
    }

    /** Re-checks the author's kinds here: the iframe is not trusted to enforce them. */
    async runAction(a) {
        if (!a || typeof a !== 'object' || !this.allowedKinds.includes(a.action)) {
            throw new Error('This action is not enabled on this page.');
        }
        switch (a.action) {
            case 'navigateToRecord':
                this[NavigationMixin.Navigate]({
                    type: 'standard__recordPage',
                    attributes: { recordId: a.recordId, actionName: 'view' }
                });
                return { summary: 'Opened the record.' };
            case 'navigateToList':
                this[NavigationMixin.Navigate]({
                    type: 'standard__objectPage',
                    attributes: { objectApiName: a.objectApiName, actionName: 'list' },
                    state: { filterName: 'Recent' }
                });
                return { summary: `Opened ${a.objectApiName} list.` };
            case 'openUrl': {
                const u = new URL(a.url);
                if (u.protocol !== 'https:') throw new Error('Only https links can be opened.');
                this[NavigationMixin.Navigate]({ type: 'standard__webPage', attributes: { url: u.toString() } });
                return { summary: 'Opened the link.' };
            }
            case 'updateField': {
                if (a.recordId !== this.recordId) throw new Error('Only the current record can be updated.');
                if (!parseList(this.contextFields).map(unqualify).includes(a.field)) {
                    throw new Error(`"${a.field}" is not a field this page exposes.`);
                }
                await updateRecord({ fields: { Id: a.recordId, [a.field]: a.value } });
                await notifyRecordUpdateAvailable([{ recordId: a.recordId }]);
                return { summary: `Updated ${a.field}.` };
            }
            case 'createTask': {
                const fields = { Subject: a.subject };
                if (a.dueDate) fields.ActivityDate = a.dueDate;
                if (a.description) fields.Description = a.description;
                if (a.whoId) fields.WhoId = a.whoId;
                if (a.whatId) fields.WhatId = a.whatId;
                await createRecord({ apiName: 'Task', fields });
                return { summary: 'Created the task.' };
            }
            default:
                throw new Error('Unsupported action.');
        }
    }
}
