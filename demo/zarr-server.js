/**
 * Minimal static file server for local zarr test data.
 * Next.js blocks files starting with '.' (like .zattrs, .zarray) from /public.
 * This server serves them without restriction on port 3457.
 *
 * Usage: node demo/zarr-server.js
 */
const http = require('http')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, 'public', 'healpix-test')
const PORT = 3457

http
  .createServer((req, res) => {
    const filePath = path.join(
      ROOT,
      decodeURIComponent((req.url ?? '/').replace(/^\//, ''))
    )
    fs.readFile(filePath, (err, data) => {
      const corsHeaders = { 'Access-Control-Allow-Origin': '*' }
      if (err) {
        res.writeHead(err.code === 'ENOENT' ? 404 : 500, corsHeaders)
        res.end()
        return
      }
      res.writeHead(200, {
        ...corsHeaders,
        'Content-Type': 'application/octet-stream',
      })
      res.end(data)
    })
  })
  .listen(PORT, () => {
    console.log(`HEALPix zarr server running at http://localhost:${PORT}`)
    console.log(`Serving: ${ROOT}`)
  })
