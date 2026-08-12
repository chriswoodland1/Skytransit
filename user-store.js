const fs = require('fs');
const path = require('path');

function publicUser(user) {
  return { email: user.email, name: user.name, role: user.role || 'beta', createdAt: user.createdAt };
}

class FileUserStore {
  constructor(filename) { this.filename = filename; }
  async ready() { return true; }
  readAll() {
    try { const data = JSON.parse(fs.readFileSync(this.filename, 'utf8')); return Array.isArray(data.users) ? data.users : []; }
    catch (error) { if (error.code !== 'ENOENT') console.error('User store read failed:', error.message); return []; }
  }
  writeAll(users) {
    fs.mkdirSync(path.dirname(this.filename), { recursive: true });
    const temporary = `${this.filename}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ users }, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, this.filename);
  }
  async findByEmail(email) { return this.readAll().find(user => user.email === email) || null; }
  async create(user) {
    const users = this.readAll();
    if (users.some(item => item.email === user.email)) { const error = new Error('DUPLICATE_USER'); error.code = 'DUPLICATE_USER'; throw error; }
    users.push(user); this.writeAll(users); return user;
  }
  async listPublic() { return this.readAll().map(publicUser).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))); }
}

class MemoryUserStore {
  constructor(seed = []) { this.users = seed.map(user => ({ ...user })); }
  async ready() { return true; }
  async findByEmail(email) { return this.users.find(user => user.email === email) || null; }
  async create(user) {
    if (await this.findByEmail(user.email)) { const error = new Error('DUPLICATE_USER'); error.code = 'DUPLICATE_USER'; throw error; }
    this.users.push({ ...user }); return user;
  }
  async listPublic() { return this.users.map(publicUser).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))); }
}

class PostgresUserStore {
  constructor(connectionString) {
    const postgres = require('postgres');
    this.sql = postgres(connectionString, { ssl: 'require', max: 5, idle_timeout: 20, connect_timeout: 10, prepare: false });
  }
  async ready() {
    await this.sql`select 1 from private.skytransit_users limit 1`;
    return true;
  }
  async findByEmail(email) {
    const rows = await this.sql`select email, name, password_hash, password_salt, role, created_at from private.skytransit_users where email = ${email} limit 1`;
    if (!rows.length) return null;
    const row = rows[0];
    return { email: row.email, name: row.name, passwordHash: row.password_hash, salt: row.password_salt, role: row.role, createdAt: new Date(row.created_at).toISOString() };
  }
  async create(user) {
    try {
      await this.sql`insert into private.skytransit_users (email, name, password_hash, password_salt, role, created_at) values (${user.email}, ${user.name}, ${user.passwordHash}, ${user.salt}, ${user.role || 'beta'}, ${user.createdAt})`;
      return user;
    } catch (error) {
      if (error.code === '23505') { error.code = 'DUPLICATE_USER'; }
      throw error;
    }
  }
  async listPublic() {
    const rows = await this.sql`select email, name, role, created_at from private.skytransit_users order by created_at desc`;
    return rows.map(row => ({ email: row.email, name: row.name, role: row.role || 'beta', createdAt: new Date(row.created_at).toISOString() }));
  }
  async close() { await this.sql.end({ timeout: 5 }); }
}

function createUserStore({ databaseUrl = process.env.DATABASE_URL, dataFile, production = false } = {}) {
  if (databaseUrl) return new PostgresUserStore(databaseUrl);
  if (production) throw new Error('DATABASE_URL must be configured in production.');
  return new FileUserStore(dataFile || path.join(__dirname, 'data', 'users.json'));
}

module.exports = { createUserStore, FileUserStore, MemoryUserStore, PostgresUserStore };
