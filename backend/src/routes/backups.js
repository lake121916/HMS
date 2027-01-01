/**
 * Super Admin Backup & Recovery API
 * Alem Ketema Enat General Hospital Management System (AKEH-HMS)
 *
 * Pure Node.js + PostgreSQL implementation:
 * - Gzipped JSON snapshots with SHA-256 checksums stored in system_backups
 * - Allowlisted public tables only (NEVER executes arbitrary SQL or exposes credentials)
 * - Safe non-destructive transactional recovery (INSERT ... ON CONFLICT DO UPDATE)
 * - Dry-run preview before recovery + explicit confirmation phrase
 * - Never overwrites audit_logs, system_backups, or active super_admin accounts
 */

const express = require('express');
const crypto = require('crypto');
const zlib = require('zlib');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize, requirePermission } = require('../middleware/auth');
const { writeAuditLog } = require('../utils/auditLogger');

const SUPER_ADMIN_ONLY = [authenticate, authorize('super_admin')];

// Tables explicitly excluded from backup payloads & restoration for security/integrity
const EXCLUDED_TABLES = new Set([
  'system_backups',
  'refresh_tokens',
  'schema_migrations'
]);

// Tables blocked from restore mutation (preserving immutable audit history & backups)
const RESTORE_PROTECTED_TABLES = new Set([
  'audit_logs',
  'system_backups',
  'refresh_tokens',
  'schema_migrations',
  'users'
]);

// Recommended default restore ordering (parents before children)
const RESTORE_PRIORITY_ORDER = [
  'hospital_financial_config',
  'departments',
  'roles',
  'permissions',
  'role_permissions',
  'services',
  'medicines',
  'inventory',
  'beds',
  'patients',
  'doctors',
  'nurses',
  'patient_encounters',
  'triage_assessments',
  'vitals',
  'encounter_assignments',
  'doctor_consultations',
  'diagnoses',
  'prescriptions',
  'lab_tests',
  'lab_results',
  'radiology_orders',
  'admissions',
  'appointments',
  'follow_ups',
  'opd_referrals',
  'invoices',
  'invoice_items',
  'payments',
  'emergency_alerts'
];

const MAX_ROWS_PER_TABLE = 25000;
const MAX_TOTAL_BACKUP_ROWS = 100000;

function parsePositiveInt(val) {
  const s = String(val ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = parseInt(s, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function quoteIdent(ident) {
  if (!/^[a-z_][a-z0-9_]*$/.test(ident)) {
    throw new Error(`Unsafe identifier rejected: ${ident}`);
  }
  return `"${ident}"`;
}

async function getAllowlistedTables(db) {
  const res = await db.query(`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
    ORDER BY tablename ASC
  `);
  return res.rows
    .map((r) => r.tablename)
    .filter((name) => !EXCLUDED_TABLES.has(name) && /^[a-z_][a-z0-9_]*$/.test(name));
}

async function getTableColumns(db, tableName) {
  const res = await db.query(
    `SELECT column_name, data_type, is_nullable, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1
     ORDER BY ordinal_position ASC`,
    [tableName]
  );
  return res.rows;
}

async function getPrimaryKeyColumns(db, tableName) {
  const res = await db.query(
    `SELECT a.attname AS column_name
     FROM pg_index i
     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
     WHERE i.indrelid = $1::regclass AND i.indisprimary
     ORDER BY array_position(i.indkey, a.attnum)`,
    [`public.${tableName}`]
  );
  return res.rows.map((r) => r.column_name);
}

function orderTablesForRestore(tableNames) {
  const rank = (name) => {
    const idx = RESTORE_PRIORITY_ORDER.indexOf(name);
    return idx === -1 ? 999 : idx;
  };
  return [...tableNames].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function redactUserRowForBackup(row) {
  const copy = { ...row };
  // Never store password hashes or active reset tokens inside downloadable backup files
  if ('password_hash' in copy) delete copy.password_hash;
  if ('reset_token' in copy) delete copy.reset_token;
  if ('reset_token_expires' in copy) delete copy.reset_token_expires;
  return copy;
}

/**
 * GET /api/admin/backups/tables
 * Returns allowlisted tables with exact row counts and restore eligibility.
 */
router.get('/tables', ...SUPER_ADMIN_ONLY, requirePermission('system:backup'), async (req, res) => {
  try {
    const tableNames = await getAllowlistedTables(pool);
    const results = [];
    for (const table of tableNames) {
      try {
        const cntRes = await pool.query(`SELECT COUNT(*)::int AS c FROM ${quoteIdent(table)}`);
        const sizeRes = await pool.query(`SELECT pg_total_relation_size($1) AS bytes`, [`public.${table}`]);
        results.push({
          name: table,
          rowCount: cntRes.rows[0]?.c || 0,
          sizeBytes: Number(sizeRes.rows[0]?.bytes || 0),
          restorable: !RESTORE_PROTECTED_TABLES.has(table),
          protectedNote: RESTORE_PROTECTED_TABLES.has(table)
            ? (table === 'audit_logs' ? 'Immutable audit history (backup-only)' :
               table === 'users' ? 'Credentials excluded (metadata backup-only)' : 'Protected system table')
            : null
        });
      } catch {
        // skip unreadable table
      }
    }
    res.json({ success: true, data: { tables: results } });
  } catch (err) {
    console.error('GET /api/admin/backups/tables error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to inspect database tables' });
  }
});

/**
 * GET /api/admin/backups
 * Lists backup history (metadata only — never sends raw payload blobs).
 */
router.get('/', ...SUPER_ADMIN_ONLY, requirePermission('system:backup'), async (req, res) => {
  try {
    const [listRes, statsRes] = await Promise.all([
      pool.query(`
        SELECT
          b.id, b.backup_code, b.backup_type, b.status,
          b.included_tables, b.row_counts, b.total_rows,
          b.size_bytes, b.checksum_sha256, b.storage_mode,
          b.notes, b.last_verified_at, b.last_restored_at,
          b.created_at,
          TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS created_by_name,
          u.email AS created_by_email
        FROM system_backups b
        LEFT JOIN users u ON u.id = b.created_by
        ORDER BY b.created_at DESC
        LIMIT 100
      `),
      pool.query(`
        SELECT
          pg_size_pretty(pg_database_size(current_database())) AS database_size,
          (SELECT COUNT(*)::int FROM system_backups) AS total_backups,
          (SELECT COUNT(*)::int FROM system_backups WHERE status IN ('verified', 'restored')) AS verified_backups,
          (SELECT MAX(created_at) FROM system_backups) AS last_backup_at,
          (SELECT MAX(last_restored_at) FROM system_backups) AS last_restored_at
      `)
    ]);

    res.json({
      success: true,
      data: {
        backups: listRes.rows,
        summary: statsRes.rows[0] || {
          database_size: '—',
          total_backups: 0,
          verified_backups: 0,
          last_backup_at: null,
          last_restored_at: null
        }
      }
    });
  } catch (err) {
    console.error('GET /api/admin/backups error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to load backup history' });
  }
});

/**
 * POST /api/admin/backups
 * Creates a real gzipped JSON backup snapshot with SHA-256 checksum.
 */
router.post('/', ...SUPER_ADMIN_ONLY, requirePermission('system:backup'), async (req, res) => {
  try {
    const { backupType = 'full_snapshot', tables: requestedTables, notes } = req.body || {};
    const validTypes = ['full_snapshot', 'selected_tables', 'schema_metadata'];
    const safeType = validTypes.includes(backupType) ? backupType : 'full_snapshot';

    const allowlisted = await getAllowlistedTables(pool);
    const allowSet = new Set(allowlisted);

    let targetTables = allowlisted;
    if (safeType === 'selected_tables') {
      if (!Array.isArray(requestedTables) || requestedTables.length === 0) {
        return res.status(400).json({ success: false, message: 'Please select at least one table to back up.' });
      }
      const invalid = requestedTables.filter((t) => !allowSet.has(t));
      if (invalid.length > 0) {
        return res.status(400).json({ success: false, message: `Unsupported or protected table(s): ${invalid.join(', ')}` });
      }
      targetTables = Array.from(new Set(requestedTables));
    }

    const rowCounts = {};
    const schema = {};
    const data = {};
    let totalRows = 0;

    for (const table of targetTables) {
      const cols = await getTableColumns(pool, table);
      schema[table] = cols.map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.is_nullable === 'YES' }));

      if (safeType === 'schema_metadata') {
        const cntRes = await pool.query(`SELECT COUNT(*)::int AS c FROM ${quoteIdent(table)}`);
        rowCounts[table] = cntRes.rows[0]?.c || 0;
        totalRows += rowCounts[table];
        continue;
      }

      if (totalRows >= MAX_TOTAL_BACKUP_ROWS) {
        return res.status(400).json({
          success: false,
          message: `Snapshot exceeds ${MAX_TOTAL_BACKUP_ROWS.toLocaleString()} total row safety limit. Please create a Selected Tables backup.`
        });
      }

      const limit = Math.min(MAX_ROWS_PER_TABLE, MAX_TOTAL_BACKUP_ROWS - totalRows);
      const qRes = await pool.query(`SELECT * FROM ${quoteIdent(table)} LIMIT $1`, [limit]);
      const rows = table === 'users' ? qRes.rows.map(redactUserRowForBackup) : qRes.rows;
      data[table] = rows;
      rowCounts[table] = rows.length;
      totalRows += rows.length;
    }

    const generatedAt = new Date().toISOString();
    const payloadObj = {
      format: 'AKEH-HMS-BACKUP-V1',
      backupType: safeType,
      generatedAt,
      generatedBy: req.user.email || req.user.id,
      note: notes ? String(notes).trim().slice(0, 500) : null,
      includedTables: targetTables,
      rowCounts,
      totalRows,
      schema,
      ...(safeType !== 'schema_metadata' ? { data } : {})
    };

    const jsonBuffer = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const gzipBuffer = zlib.gzipSync(jsonBuffer);
    const checksum = crypto.createHash('sha256').update(gzipBuffer).digest('hex');

    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const seqRes = await pool.query(`SELECT COALESCE(MAX(id), 0)::int + 1 AS next_id FROM system_backups`);
    const backupCode = `BKP-${dateTag}-${String(seqRes.rows[0].next_id).padStart(4, '0')}`;

    const insRes = await pool.query(
      `INSERT INTO system_backups (
         backup_code, backup_type, status, included_tables, row_counts,
         total_rows, payload_gzip, size_bytes, checksum_sha256,
         storage_mode, notes, created_by
       )
       VALUES ($1,$2,'completed',$3::jsonb,$4::jsonb,$5,$6,$7,$8,'database_compressed',$9,$10)
       RETURNING id, backup_code, backup_type, status, included_tables, row_counts,
                 total_rows, size_bytes, checksum_sha256, storage_mode, notes,
                 last_verified_at, last_restored_at, created_at`,
      [
        backupCode,
        safeType,
        JSON.stringify(targetTables),
        JSON.stringify(rowCounts),
        totalRows,
        gzipBuffer,
        gzipBuffer.length,
        checksum,
        notes ? String(notes).trim().slice(0, 500) : null,
        req.user.id
      ]
    );

    const backup = insRes.rows[0];
    await writeAuditLog({
      req,
      res,
      action: 'DATABASE_BACKUP_CREATED',
      entityType: 'system_backup',
      entityId: backup.id,
      newValues: {
        backup_code: backup.backup_code,
        backup_type: backup.backup_type,
        tables_count: targetTables.length,
        total_rows: totalRows,
        size_bytes: gzipBuffer.length,
        checksum_sha256: checksum
      }
    });

    res.status(201).json({
      success: true,
      message: `Backup ${backup.backup_code} created (${totalRows.toLocaleString()} rows, ${(gzipBuffer.length / 1024).toFixed(1)} KB compressed).`,
      data: { backup }
    });
  } catch (err) {
    console.error('POST /api/admin/backups error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to create database backup' });
  }
});

/**
 * POST /api/admin/backups/:id/verify
 * Verifies SHA-256 checksum, gzip decompression, and JSON structural integrity.
 */
router.post('/:id/verify', ...SUPER_ADMIN_ONLY, requirePermission('system:backup'), async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid backup ID' });

    const bRes = await pool.query(`SELECT * FROM system_backups WHERE id = $1 LIMIT 1`, [id]);
    if (!bRes.rows.length) return res.status(404).json({ success: false, message: 'Backup not found' });

    const backup = bRes.rows[0];
    if (!backup.payload_gzip) {
      return res.status(400).json({ success: false, message: 'Backup payload is missing.' });
    }

    const computedChecksum = crypto.createHash('sha256').update(backup.payload_gzip).digest('hex');
    const checksumMatch = computedChecksum === backup.checksum_sha256;
    if (!checksumMatch) {
      await pool.query(`UPDATE system_backups SET status = 'failed' WHERE id = $1`, [id]);
      return res.status(422).json({
        success: false,
        message: 'Checksum mismatch! Backup integrity verification FAILED.',
        data: { expected: backup.checksum_sha256, computed: computedChecksum }
      });
    }

    const decompressed = zlib.gunzipSync(backup.payload_gzip).toString('utf8');
    const parsed = JSON.parse(decompressed);
    if (parsed.format !== 'AKEH-HMS-BACKUP-V1' || !Array.isArray(parsed.includedTables)) {
      return res.status(422).json({ success: false, message: 'Backup payload structure is invalid.' });
    }

    const verifiedAt = new Date().toISOString();
    await pool.query(
      `UPDATE system_backups
       SET status = CASE WHEN status = 'restored' THEN 'restored' ELSE 'verified' END,
           last_verified_at = NOW()
       WHERE id = $1`,
      [id]
    );

    await writeAuditLog({
      req,
      res,
      action: 'DATABASE_BACKUP_VERIFIED',
      entityType: 'system_backup',
      entityId: id,
      newValues: {
        backup_code: backup.backup_code,
        checksum_match: true,
        tables_count: parsed.includedTables.length,
        total_rows: parsed.totalRows,
        verified_at: verifiedAt
      }
    });

    res.json({
      success: true,
      message: `Backup ${backup.backup_code} passed SHA-256 checksum & structural verification.`,
      data: {
        backup_code: backup.backup_code,
        checksumMatch: true,
        checksum: computedChecksum,
        tablesCount: parsed.includedTables.length,
        totalRows: parsed.totalRows,
        verifiedAt
      }
    });
  } catch (err) {
    console.error('POST /api/admin/backups/:id/verify error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to verify backup integrity' });
  }
});

/**
 * GET /api/admin/backups/:id/download
 * Downloads compressed (.json.gz) or plain (.json) snapshot file.
 */
router.get('/:id/download', ...SUPER_ADMIN_ONLY, requirePermission('system:backup'), async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid backup ID' });

    const bRes = await pool.query(`SELECT backup_code, payload_gzip, checksum_sha256 FROM system_backups WHERE id = $1 LIMIT 1`, [id]);
    if (!bRes.rows.length) return res.status(404).json({ success: false, message: 'Backup not found' });

    const backup = bRes.rows[0];
    const format = String(req.query.format || 'gz').toLowerCase();

    await writeAuditLog({
      req,
      res,
      action: 'DATABASE_BACKUP_DOWNLOADED',
      entityType: 'system_backup',
      entityId: id,
      newValues: { backup_code: backup.backup_code, format }
    });

    res.setHeader('X-Backup-Checksum', backup.checksum_sha256);
    if (format === 'json') {
      const jsonBuf = zlib.gunzipSync(backup.payload_gzip);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${backup.backup_code}.json"`);
      return res.send(jsonBuf);
    }

    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${backup.backup_code}.json.gz"`);
    return res.send(backup.payload_gzip);
  } catch (err) {
    console.error('GET /api/admin/backups/:id/download error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to download backup snapshot' });
  }
});

/**
 * POST /api/admin/backups/:id/restore
 * Safe transactional recovery (supports dryRun: true preview).
 * Non-destructive upsert: preserves audit_logs, system_backups, and users.
 */
router.post('/:id/restore', ...SUPER_ADMIN_ONLY, requirePermission('system:restore'), async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'Invalid backup ID' });

  const { tables: requestedTables, confirmPhrase, dryRun = false } = req.body || {};

  const bRes = await pool.query(`SELECT * FROM system_backups WHERE id = $1 LIMIT 1`, [id]);
  if (!bRes.rows.length) return res.status(404).json({ success: false, message: 'Backup not found' });
  const backup = bRes.rows[0];

  if (backup.backup_type === 'schema_metadata') {
    return res.status(400).json({ success: false, message: 'Schema-only metadata snapshots cannot restore table rows.' });
  }

  // Always verify SHA-256 before previewing or restoring
  const computedChecksum = crypto.createHash('sha256').update(backup.payload_gzip).digest('hex');
  if (computedChecksum !== backup.checksum_sha256) {
    return res.status(422).json({ success: false, message: 'Restore aborted: backup checksum verification failed.' });
  }

  const parsed = JSON.parse(zlib.gunzipSync(backup.payload_gzip).toString('utf8'));
  const snapshotData = parsed.data || {};
  const availableRestorable = Object.keys(snapshotData).filter((t) => !RESTORE_PROTECTED_TABLES.has(t));

  let selectedTables = availableRestorable;
  if (Array.isArray(requestedTables) && requestedTables.length > 0) {
    const blocked = requestedTables.filter((t) => RESTORE_PROTECTED_TABLES.has(t) || !snapshotData[t]);
    if (blocked.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Table(s) cannot be restored from this snapshot: ${blocked.join(', ')}`
      });
    }
    selectedTables = requestedTables;
  }

  if (selectedTables.length === 0) {
    return res.status(400).json({ success: false, message: 'No restorable tables selected.' });
  }

  const orderedTables = orderTablesForRestore(selectedTables);

  if (!dryRun) {
    const expectedPhrase = `RESTORE ${backup.backup_code}`;
    if (String(confirmPhrase || '').trim() !== expectedPhrase) {
      return res.status(400).json({
        success: false,
        message: `Confirmation required. Type exactly "${expectedPhrase}" to execute recovery.`
      });
    }
  }

  const allowlistedSet = new Set(await getAllowlistedTables(pool));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const summary = {};
    let totalRestored = 0;

    for (const table of orderedTables) {
      if (!allowlistedSet.has(table)) continue;
      const rows = Array.isArray(snapshotData[table]) ? snapshotData[table] : [];
      if (rows.length === 0) {
        summary[table] = { snapshotRows: 0, restoredRows: 0, skipped: 'empty' };
        continue;
      }

      const liveColsMeta = await getTableColumns(client, table);
      const liveColNames = new Set(liveColsMeta.map((c) => c.column_name));
      const pkCols = await getPrimaryKeyColumns(client, table);

      if (dryRun) {
        summary[table] = {
          snapshotRows: rows.length,
          restoredRows: rows.length,
          mode: pkCols.length > 0 ? 'upsert' : 'insert_missing'
        };
        totalRestored += rows.length;
        continue;
      }

      // Restore rows with column filtering against live schema (safe across minor migrations)
      let tableRestored = 0;
      for (const row of rows) {
        const keys = Object.keys(row).filter((k) => liveColNames.has(k));
        if (keys.length === 0) continue;

        const quotedCols = keys.map(quoteIdent).join(', ');
        const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
        const values = keys.map((k) => {
          const v = row[k];
          if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
            return JSON.stringify(v);
          }
          return v;
        });

        let sql = `INSERT INTO ${quoteIdent(table)} (${quotedCols}) VALUES (${placeholders})`;
        if (pkCols.length > 0 && pkCols.every((pk) => keys.includes(pk))) {
          const updateCols = keys.filter((k) => !pkCols.includes(k));
          const pkQuoted = pkCols.map(quoteIdent).join(', ');
          if (updateCols.length > 0) {
            const setClause = updateCols.map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`).join(', ');
            sql += ` ON CONFLICT (${pkQuoted}) DO UPDATE SET ${setClause}`;
          } else {
            sql += ` ON CONFLICT (${pkQuoted}) DO NOTHING`;
          }
        }
        await client.query(sql, values);
        tableRestored++;
      }

      // Re-sync serial sequence if table has an integer id column with a sequence
      if (pkCols.length === 1 && pkCols[0] === 'id') {
        const seqCheck = await client.query(`SELECT pg_get_serial_sequence($1, 'id') AS seq`, [`public.${table}`]);
        if (seqCheck.rows[0]?.seq) {
          await client.query(
            `SELECT setval($1, COALESCE((SELECT MAX(id) FROM ${quoteIdent(table)}), 1), true)`,
            [seqCheck.rows[0].seq]
          );
        }
      }

      summary[table] = { snapshotRows: rows.length, restoredRows: tableRestored };
      totalRestored += tableRestored;
    }

    if (dryRun) {
      await client.query('ROLLBACK');
      return res.json({
        success: true,
        message: `Dry-run complete: ${totalRestored.toLocaleString()} row(s) across ${orderedTables.length} table(s) ready to recover.`,
        data: { dryRun: true, backup_code: backup.backup_code, totalRows: totalRestored, tables: summary }
      });
    }

    await client.query(
      `UPDATE system_backups SET status = 'restored', last_restored_at = NOW(), last_verified_at = COALESCE(last_verified_at, NOW()) WHERE id = $1`,
      [id]
    );

    await writeAuditLog({
      db: client,
      req,
      res,
      action: 'DATABASE_BACKUP_RESTORED',
      entityType: 'system_backup',
      entityId: id,
      newValues: {
        backup_code: backup.backup_code,
        tables_count: orderedTables.length,
        total_rows_restored: totalRestored,
        summary
      }
    });

    await client.query('COMMIT');
    res.json({
      success: true,
      message: `Recovery completed from ${backup.backup_code}: ${totalRestored.toLocaleString()} row(s) restored across ${orderedTables.length} table(s).`,
      data: { dryRun: false, backup_code: backup.backup_code, totalRows: totalRestored, tables: summary }
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /api/admin/backups/:id/restore error:', err.message);
    res.status(500).json({ success: false, message: `Restore failed and was safely rolled back: ${err.message}` });
  } finally {
    client.release();
  }
});

/**
 * DELETE /api/admin/backups/:id
 * Deletes a stored backup snapshot (never affects live hospital tables).
 */
router.delete('/:id', ...SUPER_ADMIN_ONLY, requirePermission('system:backup'), async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid backup ID' });

    const delRes = await pool.query(`DELETE FROM system_backups WHERE id = $1 RETURNING id, backup_code`, [id]);
    if (!delRes.rows.length) return res.status(404).json({ success: false, message: 'Backup not found' });

    await writeAuditLog({
      req,
      res,
      action: 'DATABASE_BACKUP_DELETED',
      entityType: 'system_backup',
      entityId: id,
      oldValues: { backup_code: delRes.rows[0].backup_code }
    });

    res.json({ success: true, message: `Backup ${delRes.rows[0].backup_code} deleted.` });
  } catch (err) {
    console.error('DELETE /api/admin/backups/:id error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to delete backup snapshot' });
  }
});

module.exports = router;
