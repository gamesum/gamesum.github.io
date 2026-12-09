// A small in-memory Firestore for handler tests: collection/doc get, set
// (merge), update, create, where(==, >=, in)/orderBy/limit queries,
// transactions (serialized, reads before writes) and batches. Only what the
// community functions use.
let autoId = 0;

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

class Snap {
  constructor(ref, data) { this.ref = ref; this.id = ref.id; this._d = data; this.exists = data !== undefined; }
  data() { return clone(this._d); }
  get(f) { return this._d ? this._d[f] : undefined; }
}

class QuerySnap {
  constructor(docs) { this.docs = docs; this.size = docs.length; this.empty = docs.length === 0; }
  forEach(fn) { this.docs.forEach(fn); }
}

class DocRef {
  constructor(store, coll, id) { this.store = store; this.coll = coll; this.id = id; this.path = `${coll}/${id}`; }
  collection(name) { return new Query(this.store, `${this.path}/${name}`); }
  async get() { return new Snap(this, clone(this.store.data.get(this.path))); }
  async set(d, o) { this.store._set(this, d, o); }
  async update(d) { this.store._update(this, d); }
  async create(d) { if (this.store.data.has(this.path)) throw new Error("ALREADY_EXISTS"); this.store._set(this, d); }
  async delete() { this.store.data.delete(this.path); }
}

class Query {
  constructor(store, coll, filters = [], order = null, lim = null) {
    Object.assign(this, { store, coll, filters, order, lim });
  }
  doc(id) { return new DocRef(this.store, this.coll, id || `auto${String(++autoId).padStart(12, "0")}`); }
  where(f, op, v) { return new Query(this.store, this.coll, [...this.filters, [f, op, v]], this.order, this.lim); }
  orderBy(f, dir = "asc") { return new Query(this.store, this.coll, this.filters, [f, dir], this.lim); }
  limit(n) { return new Query(this.store, this.coll, this.filters, this.order, n); }
  async get() {
    let rows = [];
    for (const [path, d] of this.store.data) {
      const slash = path.lastIndexOf("/");
      if (path.slice(0, slash) !== this.coll) continue;
      const ok = this.filters.every(([f, op, v]) =>
        op === "==" ? d[f] === v : op === ">=" ? d[f] >= v : op === "in" ? v.includes(d[f]) : false);
      if (ok) rows.push(new Snap(new DocRef(this.store, this.coll, path.slice(slash + 1)), clone(d)));
    }
    if (this.order) {
      const [f, dir] = this.order;
      rows.sort((a, b) => ((a._d[f] > b._d[f]) - (a._d[f] < b._d[f])) * (dir === "desc" ? -1 : 1));
    }
    if (this.lim != null) rows = rows.slice(0, this.lim);
    return new QuerySnap(rows);
  }
}

class FakeFirestore {
  constructor() { this.data = new Map(); this._lock = Promise.resolve(); }
  collection(name) { return new Query(this, name); }
  _set(ref, d, o) {
    const prev = this.data.get(ref.path);
    this.data.set(ref.path, o && o.merge && prev ? { ...prev, ...clone(d) } : clone(d));
  }
  _update(ref, d) {
    const prev = this.data.get(ref.path);
    if (!prev) throw new Error(`NOT_FOUND ${ref.path}`);
    this.data.set(ref.path, { ...prev, ...clone(d) });
  }
  batch() {
    const ops = [];
    return {
      set: (r, d, o) => ops.push(() => this._set(r, d, o)),
      update: (r, d) => ops.push(() => this._update(r, d)),
      delete: (r) => ops.push(() => this.data.delete(r.path)),
      commit: async () => ops.forEach((f) => f()),
    };
  }
  async getAll(...refs) { return Promise.all(refs.map((r) => r.get())); }
  /** Serialized like Firestore's own: one transaction sees the other's writes. */
  runTransaction(fn) {
    const run = async () => {
      const ops = [];
      const tx = {
        get: (r) => r.get(),
        set: (r, d, o) => { ops.push(() => this._set(r, d, o)); return tx; },
        update: (r, d) => { ops.push(() => this._update(r, d)); return tx; },
        create: (r, d) => { ops.push(() => { if (this.data.has(r.path)) throw new Error("ALREADY_EXISTS"); this._set(r, d); }); return tx; },
        delete: (r) => { ops.push(() => this.data.delete(r.path)); return tx; },
      };
      const out = await fn(tx);
      ops.forEach((f) => f());
      return out;
    };
    const p = this._lock.then(run, run);
    this._lock = p.catch(() => {});
    return p;
  }
  /** Test helper: the docs in a collection, as {id: data}. */
  dump(coll) {
    const out = {};
    for (const [path, d] of this.data) {
      const slash = path.lastIndexOf("/");
      if (path.slice(0, slash) === coll) out[path.slice(slash + 1)] = clone(d);
    }
    return out;
  }
}

module.exports = { FakeFirestore };
