const express = require('express');
const app = express();
const cors = require('cors');
const path = require('path');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const { specs, swaggerUi } = require('./config/swagger');

// Import utilities and config
const config = require('./config');
const db = require('./db');
const { requestLogger, errorLogger } = require('./utils/logger');
const { responseFormatter } = require('./middleware/responseFormatter');
const { BaseError } = require('./utils/errors');

//Import Routes
const nftlisterRoute = require('./routes/nft/nftsearch');
const portfolioRoute = require('./routes/portfolio/portfolio');
const attendanceRoute = require('./routes/kerkarcreations/attendance');
const { createAdminRouter } = require('./routes/admin/admin');
const { createNextUiRouter } = require('./routes/admin/nextUi');
const hubRoute = require('./routes/hub/hub');
const hubMcpRoute = require('./routes/hub/mcp');
const { createOAuthRouter } = require('./routes/oauth');

//Middleware
// Security middleware
app.use(helmet({
    contentSecurityPolicy: false, // Disable CSP for API usage
    crossOriginEmbedderPolicy: false
}));

// Compression middleware
app.use(compression());

// CORS comes before the rate limiter, so a 429 also carries the CORS headers. Without that a browser
// reports "blocked by CORS policy" and hides that the real problem is the limit.
app.use(cors());

// Behind a Cloudflare tunnel every request reaches the container from the Docker gateway. Trusting
// private/loopback hops makes req.ip the visitor's address (from X-Forwarded-For), so the limits below
// are per visitor and not one bucket shared by the whole internet.
app.set('trust proxy', 'loopback, linklocal, uniquelocal');

// The live screen asks every few seconds, so it comes before the shared limit and the request log; it has a limit of its own.
app.use('/live', require('./routes/live'));
// What agents report about their own work: often, and not for the log either.
app.use('/hub/signals', require('./routes/hub/signals'));
// Where Atit is, from his phone: the same, and never in the log.
app.use('/hub/locations', require('./routes/hub/locations'));
app.use('/hub/health', require('./routes/hub/health'));

// Rate limiting
const rateLimitConfig = config.getRateLimitConfig();
const limiter = rateLimit({
    windowMs: rateLimitConfig.windowMs,
    max: rateLimitConfig.max,
    message: {
        error: 'Too many requests',
        message: 'Please try again later'
    },
    standardHeaders: true,
    legacyHeaders: false,
    // The portfolio's data, images and demo pages are public and static: a page view fetches a dozen
    // of them. Only the ORCID lookup (it calls an outside service) stays limited.
    // The admin dashboard has its own limits (a generous one for the page and a strict one for sign-in),
    // because one page view makes several calls.
    skip: (req) => req.path === '/admin' || req.path.startsWith('/admin/') || req.path === '/admin-classic' || req.path.startsWith('/admin-classic/') || req.path === '/admin-next' || req.path.startsWith('/admin-next/') || req.path.startsWith('/hub/') ||
        (req.path.startsWith('/portfolio/') && !req.path.includes('/publications')),
});
app.use(limiter);

// A paper doc upload or file write is large: its route parses the body itself, only after the admin session check.
const DOC_UPLOAD = /^\/admin(?:-classic)?\/api\/papers\/[^/]+\/docs\/?$/i;
const FILE_WRITE = /^\/admin(?:-classic)?\/api\/papers\/[^/]+\/file(\/move)?\/?$/i;
const WARDROBE_PHOTO = /^\/admin(?:-classic)?\/api\/wardrobe\/items\/[^/]+\/photo\/?$/i;
const exceptDocUpload = (parse) => (req, res, next) => ((req.method === 'POST' && DOC_UPLOAD.test(req.path)) || (req.method !== 'GET' && FILE_WRITE.test(req.path)) || (req.method === 'PUT' && WARDROBE_PHOTO.test(req.path)) ? next() : parse(req, res, next));
app.use(exceptDocUpload(express.json({ limit: '10mb' })));
app.use(exceptDocUpload(express.urlencoded({ extended: true, limit: '10mb' })));

// Request logging and correlation ID
app.use(requestLogger);

// Response formatter
app.use(responseFormatter);

// HTTP request logging (skipped under test: it floods the test output)
if (process.env.NODE_ENV === 'test') {
    // no request log
} else if (config.isDevelopment()) {
    app.use(morgan('dev'));
} else {
    app.use(morgan('combined'));
}

app.use(express.static("html"));

// Admin dashboard (off unless ADMIN_KEY is set in .env)
app.use(['/admin', '/admin-classic'], createAdminRouter()); // one router: shared sign-in limit
const nextUi = createNextUiRouter();
if (nextUi) app.use('/admin', nextUi);
// Old address of the React admin. The browser keeps the #/ part across the redirect.
app.use('/admin-next', (req, res) => res.redirect(302, '/admin/'));

// OAuth for /hub/mcp (off unless HUB_PUBLIC_URL and ADMIN_KEY are set): well-known metadata, /authorize, /token,
// /register and /revoke at the root, as the MCP SDK requires. Consent happens on the dashboard.
app.use(createOAuthRouter());

// Private hub API: key-protected, with its own limit, deliberately not listed in /api.
// The MCP endpoint goes first, because the hub router answers every other /hub path.
app.use('/hub/picture', require('./routes/hub/picture')); // one-time picture links (a token is the credential)
app.use('/hub/upload', require('./routes/hub/upload')); // one-time upload links, before the key-protected routes
app.use('/hub/mcp', hubMcpRoute);
app.use('/hub', hubRoute);

app.use('/api/v1/nft', nftlisterRoute);
app.use('/api/v1/portfolio', portfolioRoute);
app.use('/api/v1/kerkarcreations/attendance', attendanceRoute);

// Legacy routes (for backward compatibility)
app.use('/nft', nftlisterRoute);
app.use('/portfolio', portfolioRoute);
app.use('/kerkarcreations/attendance', attendanceRoute);

// Swagger API Documentation
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(specs, {
    explorer: true,
    customCss: '.swagger-ui .topbar { display: none }',
    customSiteTitle: 'Personal APIs Documentation'
}));

/**
 * @swagger
 * /health:
 *   get:
 *     summary: Health check endpoint
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: System health status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: OK
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *                 uptime:
 *                   type: number
 *                 database:
 *                   type: object
 *                   example: { status: healthy, migrations: 1 }
 */
// Health check endpoint
app.get('/health', (req, res) => {
    try {
        const dbHealth = db.health();
        const healthCheck = {
            status: dbHealth.status === 'healthy' ? 'OK' : 'WARNING',
            timestamp: new Date().toISOString(),
            uptime: process.uptime(),
            environment: config.get('NODE_ENV'),
            version: require('./package.json').version,
            database: dbHealth
        };
        // Backups failing (unwritable or missing folder) is a warning, not an outage: the status code stays 200.
        if (dbHealth.status === 'healthy') {
            const failing = require('./services/backup').lastError(db.get());
            healthCheck.backups = failing ? { status: 'failing', error: failing.message, since: failing.at } : { status: 'ok' };
            if (failing) healthCheck.status = 'WARNING';
        }

        const statusCode = dbHealth.status === 'healthy' ? 200 : 503;
        res.status(statusCode).json(healthCheck);
    } catch (error) {
        res.status(503).json({
            status: 'ERROR',
            timestamp: new Date().toISOString(),
            error: error.message
        });
    }
});

/**
 * @swagger
 * /api:
 *   get:
 *     summary: API information and endpoints
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: API information and available endpoints
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 name:
 *                   type: string
 *                 version:
 *                   type: string
 *                 description:
 *                   type: string
 *                 endpoints:
 *                   type: object
 */
// API Info endpoint
app.get('/api', (req, res) => {
    res.json({
        name: 'Personal APIs',
        version: '1.0.0',
        description: 'A collection of personal API endpoints',
        documentation: 'https://github.com/atitkh/personal-apis',
        endpoints: {
            health: '/health',
            v1: {
                nft: '/api/v1/nft',
                portfolio: '/api/v1/portfolio',
                attendance: '/api/v1/kerkarcreations/attendance'
            },
            legacy: {
                note: 'Legacy endpoints maintained for backward compatibility',
                nft: '/nft',
                portfolio: '/portfolio',
                attendance: '/kerkarcreations/attendance'
            }
        },
        rateLimit: {
            general: '100 requests per 15 minutes'
        }
    });
});

// Global error handling middleware
app.use(errorLogger);

app.use((err, req, res, next) => {
    // Handle errors using response formatter
    res.error(err);
});

// 404 handler
app.use('*', (req, res) => {
    res.notFound('Route');
});

//main route
// app.get('/', (req, res) => {
//     res.setHeader('Content-type','text/html')
//     res.sendFile(path.join(__dirname, '/html/index.html'));
// });

// Open the hub database (and apply migrations) at boot. A failure is logged and shows up in /health, but
// the portfolio keeps serving: it does not depend on the database.
if (!config.isTest()) {
    try {
        db.get();
        require('./services/backup').start();
        require('./services/webhooks').start(() => db.get());
        require('./services/embeddings').start(() => db.get());
        require('./services/projectsGitea').start(() => db.get());
        require('./services/tailscaleSync').start(() => db.get());
        require('./services/papersGit').start(() => db.get());
        require('./services/papersOverleafAuto').start(() => db.get());
        require('./services/publications').start(() => db.get());
        require('./services/taskPrs').start(() => db.get());
        require('./services/liveShows').start(() => db.get());
        require('./services/connections').start(() => db.get());
        require('./services/signalStore').start(() => db.get());
        require('./services/timeZone').start(() => db.get()); // before what files days
        require('./services/workLifelog').start(() => db.get());
    } catch (err) {
        console.error('Hub database failed to open:', err);
    }
}

//listen
const port = config.get('PORT');

// Only start server if not in test environment
if (!config.isTest()) {
    const server = app.listen(port, () => {
        console.log(`🚀 Server running on port ${port}`);
    });

    const shutdown = () => {
        server.close();
        require('./services/connections').stop();
        try { require('./services/signalStore').flush(db.get()); } catch (err) { /* the database never opened */ }
        db.close();
        process.exit(0);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}

// Export app for testing
module.exports = app;
