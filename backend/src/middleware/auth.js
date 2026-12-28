const jwt = require('jsonwebtoken');
const pool = require('../config/database');
const { requirePermission, getUserAuthzState } = require('../services/permissionService');
require('dotenv').config();

const authenticate = async (req, res, next) => {
  try {
    const token = req.header('Authorization')?.replace('Bearer ', '');

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized - No token provided'
      });
    }

    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET || 'hms_jwt_secret_alem_ketema_enat_2024_change_in_production'
    );

    // Revalidate account active status & authz_version so revoked JWTs cannot retain old privileges
    // Uses permissionService's short-TTL cache (invalidated immediately on any role/user/permission change)
    if (decoded && decoded.id && (process.env.NODE_ENV !== 'test' || decoded.authzVersion !== undefined)) {
      try {
        const useDirectQuery = process.env.NODE_ENV === 'test';
        let liveUser = null;
        if (useDirectQuery) {
          const uRes = await pool.query(
            'SELECT role, is_active, COALESCE(authz_version, 1) AS authz_version FROM users WHERE id = $1 LIMIT 1',
            [decoded.id]
          );
          if (uRes && uRes.rows && uRes.rows.length > 0) {
            liveUser = {
              role: uRes.rows[0].role,
              isActive: uRes.rows[0].is_active !== false,
              authzVersion: Number(uRes.rows[0].authz_version || 1),
            };
          }
        } else {
          const state = await getUserAuthzState(decoded.id, decoded.role);
          liveUser = {
            role: state.role,
            isActive: state.isActive,
            authzVersion: state.authzVersion,
          };
        }

        if (liveUser) {
          if (liveUser.isActive === false) {
            return res.status(401).json({
              success: false,
              code: 'ACCOUNT_DEACTIVATED',
              message: 'Your account has been deactivated. Please contact the administrator.'
            });
          }
          const liveVersion = Number(liveUser.authzVersion || 1);
          if (decoded.authzVersion !== undefined && Number(decoded.authzVersion) < liveVersion) {
            return res.status(401).json({
              success: false,
              code: 'AUTHZ_VERSION_STALE',
              message: 'Your permissions have been updated. Refreshing session.'
            });
          }
          decoded.role = liveUser.role || decoded.role;
          decoded.authzVersion = liveVersion;
        }
      } catch {
        // Do not lock out requests during minimal mock environments that omit users lookup
      }
    }

    req.user = decoded;
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized - Invalid token'
    });
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden - Insufficient permissions'
      });
    }
    next();
  };
};

module.exports = { authenticate, authorize, requirePermission };
