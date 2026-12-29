const express = require('express');
const { openFactoryDb, createRepo } = require('./db');

function createFactoryRouter(repo) {
  const router = express.Router();

  const handler = fn => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  };
  const missing = (res, what) => res.status(404).json({ error: what + ' not found' });

  router.get('/api/clients', handler(async (req, res) => res.json(await repo.listClients())));
  router.post('/api/clients', handler(async (req, res) => res.status(201).json(await repo.createClient(req.body || {}))));
  router.get('/api/clients/:id', handler(async (req, res) => {
    const c = await repo.getClient(req.params.id);
    c ? res.json(c) : missing(res, 'client');
  }));
  router.patch('/api/clients/:id', handler(async (req, res) => {
    const c = await repo.updateClient(req.params.id, req.body || {});
    c ? res.json(c) : missing(res, 'client');
  }));
  router.delete('/api/clients/:id', handler(async (req, res) => {
    (await repo.deleteClient(req.params.id)) ? res.json({ ok: true }) : missing(res, 'client');
  }));

  router.get('/api/accounts', handler(async (req, res) => res.json(await repo.listAccounts(req.query.clientId))));
  router.post('/api/accounts', handler(async (req, res) => res.status(201).json(await repo.createAccount(req.body || {}))));
  router.get('/api/accounts/:id', handler(async (req, res) => {
    const a = await repo.getAccount(req.params.id);
    a ? res.json(a) : missing(res, 'account');
  }));
  router.patch('/api/accounts/:id', handler(async (req, res) => {
    const a = await repo.updateAccount(req.params.id, req.body || {});
    a ? res.json(a) : missing(res, 'account');
  }));
  router.delete('/api/accounts/:id', handler(async (req, res) => {
    (await repo.deleteAccount(req.params.id)) ? res.json({ ok: true }) : missing(res, 'account');
  }));

  return router;
}

async function mountFactory(app) {
  const repo = createRepo(await openFactoryDb());
  app.use('/factory', express.json(), createFactoryRouter(repo));
  return repo;
}

module.exports = { createFactoryRouter, mountFactory };
