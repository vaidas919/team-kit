'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Roster = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  const ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
  const COLOUR_RE = /^#[0-9a-fA-F]{6}$/;
  const KINDS = ['owner', 'developer', 'designer', 'lead', 'system'];
  const RESERVED = ['all'];

  class Role {
    constructor(o) {
      if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('role must be an object');
      if (typeof o.id !== 'string' || !ID_RE.test(o.id)) throw new Error(`bad role id ${JSON.stringify(o.id)}`);
      if (RESERVED.includes(o.id)) throw new Error(`role id "${o.id}" is reserved`);
      if (!KINDS.includes(o.kind)) throw new Error(`role ${o.id}: bad kind ${JSON.stringify(o.kind)}`);
      for (const k of ['colour', 'colourDark']) if (!COLOUR_RE.test(o[k])) throw new Error(`role ${o.id}: bad ${k}`);
      if (typeof o.order !== 'number' || !Number.isFinite(o.order)) throw new Error(`role ${o.id}: bad order`);
      const name = typeof o.name === 'string' && o.name.trim() && o.name.length <= 40 ? o.name.trim() : o.id;
      const title = typeof o.title === 'string' ? o.title.slice(0, 60) : '';
      Object.defineProperties(this, {
        id: { value: o.id, enumerable: true }, name: { value: name, enumerable: true }, kind: { value: o.kind, enumerable: true },
        title: { value: title, enumerable: true }, colour: { value: o.colour, enumerable: true }, colourDark: { value: o.colourDark, enumerable: true },
        avatar: { value: o.avatar === true, enumerable: true }, order: { value: o.order, enumerable: true },
        active: { value: o.active !== false, enumerable: true }, usage: { value: o.usage === true, enumerable: true },
      });
      Object.freeze(this);
    }
    get label() { return this.title ? `${this.name} (${this.title})` : this.name; }
    get isParticipant() { return this.active && this.kind !== 'owner' && this.kind !== 'system'; }
    get avatarUrl() { return this.avatar ? `/avatars/${this.id}.svg` : null; }
    initial() { return this.name.charAt(0).toUpperCase(); }
  }

  class Roster {
    constructor(roles) {
      const seen = new Set();
      for (const r of roles) { if (seen.has(r.id)) throw new Error(`duplicate role id "${r.id}"`); seen.add(r.id); }
      this.roles = Object.freeze(roles.slice().sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1)));
      this.byId = new Map(this.roles.map((r) => [r.id, r]));
      Object.freeze(this);
    }
    static fromJSON(j) {
      if (!j || typeof j !== 'object' || !Array.isArray(j.roles) || j.roles.length === 0) throw new Error('roster needs a non-empty "roles" list');
      return new Roster(j.roles.map((o) => new Role(o)));
    }
    toJSON() { return { version: 1, roles: this.roles.map((r) => ({ ...r })) }; }
    get(id) { return this.byId.get(id) || null; }
    idOf(word) { const w = String(word).toLowerCase(); if (this.byId.has(w)) return w; const r = this.roles.find((x) => x.name.toLowerCase() === w); return r ? r.id : w; }
    has(id) { return this.byId.has(id); }
    participants() { return this.roles.filter((r) => r.isParticipant).map((r) => r.id); }
    usageIds() { return this.roles.filter((r) => r.active && r.usage).map((r) => r.id); }
    avatarIds() { return this.roles.filter((r) => r.avatar).map((r) => r.id); }
    label(id) { const r = this.get(id); return r ? r.label : id; }
    colour(id, dark) { const r = this.get(id); return r ? (dark ? r.colourDark : r.colour) : null; }
  }
  return { Role, Roster, ID_RE, KINDS };
}));
