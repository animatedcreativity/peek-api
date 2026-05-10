import mysql from 'mysql2/promise'

const {
  PEEK_DB_HOST = '127.0.0.1',
  PEEK_DB_PORT = '3306',
  PEEK_DB_USER = 'root',
  PEEK_DB_PASSWORD = '',
  PEEK_DB_NAME = 'peek-api',
} = process.env

export const pool = mysql.createPool({
  host: PEEK_DB_HOST,
  port: Number(PEEK_DB_PORT),
  user: PEEK_DB_USER,
  password: PEEK_DB_PASSWORD,
  database: PEEK_DB_NAME,
  waitForConnections: true,
  connectionLimit: 8,
  decimalNumbers: true,
})

export async function q(sql, params) {
  const [rows] = await pool.execute(sql, params)
  return rows
}

export async function q1(sql, params) {
  const rows = await q(sql, params)
  return rows[0]
}
