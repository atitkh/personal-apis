const request = require('supertest');
const app = require('../app');

describe('API Health and Info', () => {
    test('GET /health reports a healthy database without leaking connection details', async () => {
        const response = await request(app).get('/health').expect(200);

        expect(response.body).toHaveProperty('status', 'OK');
        expect(response.body).toHaveProperty('timestamp');
        expect(response.body).toHaveProperty('uptime');
        expect(response.body.database).toMatchObject({ status: 'healthy' });
        expect(JSON.stringify(response.body)).not.toMatch(/host|mongodb|\.db/i);
    });

    test('GET /api should return API information', async () => {
        const response = await request(app)
            .get('/api')
            .expect(200);

        expect(response.body).toHaveProperty('name', 'Personal APIs');
        expect(response.body).toHaveProperty('version');
        expect(response.body).toHaveProperty('endpoints');
        expect(response.body.endpoints).toHaveProperty('v1');
        expect(response.body.endpoints).toHaveProperty('legacy');
        expect(response.body.endpoints).not.toHaveProperty('auth');
    });

    test('GET /nonexistent should return 404', async () => {
        const response = await request(app)
            .get('/nonexistent')
            .expect(404);

        expect(response.body).toHaveProperty('error');
        expect(response.body.error).toHaveProperty('message', 'Route not found');
    });
});

describe('Protected routes', () => {
    test('the old attendance and NFT routes are gone', async () => {
        for (const base of ['', '/api/v1']) {
            await request(app).get(`${base}/kerkarcreations/attendance`).expect(404);
            await request(app).get(`${base}/kerkarcreations/attendance/get`).expect(404);
            await request(app).post(`${base}/kerkarcreations/attendance/add?name=x`).expect(404);
            await request(app).get(`${base}/nft`).expect(404);
            await request(app).get(`${base}/nft/all`).expect(404);
        }
    });

    test('the old login routes are gone', async () => {
        await request(app).post('/auth/login').expect(404);
        await request(app).post('/auth/register').expect(404);
    });
});
