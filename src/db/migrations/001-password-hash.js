export function up(db) {
  const columns = db.prepare('PRAGMA table_info(users)').all();
  const hasPasswordHash = columns.some((column) => column.name === 'password_hash');

  if (!hasPasswordHash) {
    db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
  }
}
