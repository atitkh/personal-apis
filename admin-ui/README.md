# admin-ui (React + Mantine, served at /admin-next)
Build on the host (no local node deps needed), output lands in routes/admin/dist-next:
`docker run --rm -v "$PWD/..":/repo -w /repo/admin-ui node:20 sh -c "npm install --no-audit --no-fund && npm run build"`
The compose bind mount then serves it; the Docker image build also runs this in a node build stage.
