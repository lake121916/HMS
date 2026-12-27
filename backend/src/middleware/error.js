const errorHandler = (err, req, res, next) => {
  console.error(err.stack || err);

  if (err.code === '23505') {
    return res.status(409).json({
      success: false,
      message: 'Resource already exists'
    });
  }

  if (err.code === '23503') {
    return res.status(400).json({
      success: false,
      message: 'Referenced resource does not exist'
    });
  }

  const isDbConnError =
    err.code === 'ECONNREFUSED' ||
    err.code === '28P01' ||
    err.code === '3D000' ||
    err.name === 'AggregateError' ||
    String(err.message || '').toLowerCase().includes('database') ||
    String(err.message || '').toLowerCase().includes('password authentication failed');

  const safeMessage = isDbConnError
    ? 'Database connection failed. Please ensure PostgreSQL is running and backend/.env is configured.'
    : (err.message || 'Internal server error');

  res.status(err.status || 500).json({
    success: false,
    message: safeMessage,
    error: process.env.NODE_ENV === 'development' ? err : undefined
  });
};

const notFound = (req, res) => {
  res.status(404).json({
    success: false,
    message: 'Resource not found'
  });
};

module.exports = { errorHandler, notFound };
