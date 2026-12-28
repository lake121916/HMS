const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');

// Procedures module has been retired from Doctor Consultation; preserve route safely.
router.get('/', authenticate, (req, res) => {
  res.json({ success: true, data: { procedures: [] } });
});

router.all('*', authenticate, (req, res) => {
  res.status(410).json({
    success: false,
    message: 'Procedures module has been retired from this HMS deployment.'
  });
});

module.exports = router;
