import { Pool } from "pg";

/** A user as the API shows it. The password hash is not part of it. */
export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  disabled: boolean;
}

/** Only login reads the hash (findByEmail). */
export interface UserWithHash extends UserRecord {
  passwordHash: string;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  disabled: boolean;
}

const toRecord = (row: UserRow): UserRecord => ({
  id: row.id,
  email: row.email,
  displayName: row.display_name,
  disabled: row.disabled,
});

/** Reads from this cloud's database (the users are replicated to it). */
export const findByEmail = async (pool: Pool, email: string): Promise<UserWithHash | null> => {
  const { rows } = await pool.query<UserRow & { password_hash: string }>(
    "SELECT id, email, display_name, disabled, password_hash FROM app.users WHERE email = $1",
    [email],
  );
  const row = rows[0];
  return row ? { ...toRecord(row), passwordHash: row.password_hash } : null;
};

export const findById = async (pool: Pool, id: string): Promise<UserRecord | null> => {
  const { rows } = await pool.query<UserRow>(
    "SELECT id, email, display_name, disabled FROM app.users WHERE id = $1",
    [id],
  );
  return rows[0] ? toRecord(rows[0]) : null;
};
