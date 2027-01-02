require("dotenv").config();
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const { getProductos, actualizarProducto, reordenarProductos, agregarProducto, eliminarProducto, obtenerTextoPortada, guardarTextoPortada, getCategorias, guardarCategorias } = require("./sheets");
const { generarCatalogoPDF } = require("./catalogo-pdf");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// Sesion "sin estado": un token firmado (HMAC) guardado en una cookie.
// A diferencia de la sesion en memoria, sobrevive a los reinicios de Render
// (el plan gratis duerme el servicio tras 15 min sin uso).
const SECRET = process.env.SESSION_SECRET || "cambiar-este-secreto";
const COOKIE = "tc_panel";
const DURACION_MS = 1000 * 60 * 60 * 24 * 3; // 3 dias

function firmar(texto) {
  return crypto.createHmac("sha256", SECRET).update(texto).digest("base64url");
}

function crearToken() {
  const cuerpo = Buffer.from(JSON.stringify({ exp: Date.now() + DURACION_MS })).toString("base64url");
  return `${cuerpo}.${firmar(cuerpo)}`;
}

function tokenValido(token) {
  if (!token) return false;
  const [cuerpo, firma] = token.split(".");
  if (!cuerpo || !firma) return false;
  const esperada = Buffer.from(firmar(cuerpo));
  const recibida = Buffer.from(firma);
  if (esperada.length !== recibida.length || !crypto.timingSafeEqual(esperada, recibida)) return false;
  try {
    const datos = JSON.parse(Buffer.from(cuerpo, "base64url").toString());
    return typeof datos.exp === "number" && datos.exp > Date.now();
  } catch (err) {
    return false;
  }
}

function leerCookie(req, nombre) {
  const header = req.headers.cookie || "";
  for (const parte of header.split(";")) {
    const [k, ...v] = parte.trim().split("=");
    if (k === nombre) return v.join("=");
  }
  return null;
}

function estaLogueado(req) {
  return tokenValido(leerCookie(req, COOKIE));
}

function ponerCookie(req, res, valor, maxAgeMs) {
  const segura = req.secure || req.headers["x-forwarded-proto"] === "https";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${valor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${segura ? "; Secure" : ""}`
  );
}

function requireLogin(req, res, next) {
  if (estaLogueado(req)) return next();
  return res.status(401).json({ error: "Tu sesión venció, volvé a ingresar" });
}

// --- Login ---
app.post("/api/login", (req, res) => {
  const { usuario, clave } = req.body || {};
  if (usuario === process.env.ADMIN_USER && clave === process.env.ADMIN_PASS) {
    ponerCookie(req, res, crearToken(), DURACION_MS);
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: "Usuario o clave incorrectos" });
});

app.post("/api/logout", (req, res) => {
  ponerCookie(req, res, "", 0);
  res.json({ ok: true });
});

app.get("/api/session", (req, res) => {
  res.json({ logueado: estaLogueado(req) });
});

// --- Productos ---
app.get("/api/productos", requireLogin, async (req, res) => {
  try {
    const productos = await getProductos();
    res.json(productos);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/productos/:rowNumber", requireLogin, async (req, res) => {
  try {
    const rowNumber = Number(req.params.rowNumber);
    const { nombre, categoria, subcategoria, tambien, precio, activo, imagen, sinStock } = req.body || {};
    await actualizarProducto(rowNumber, { nombre, categoria, subcategoria, tambien, precio, activo, imagen, sinStock });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/productos", requireLogin, async (req, res) => {
  try {
    const { nombre, precio, categoria, subcategoria, tambien, descripcion, imagen, activo, sinStock } = req.body || {};
    if (!nombre || !nombre.trim()) {
      return res.status(400).json({ error: "El nombre es obligatorio" });
    }
    const resultado = await agregarProducto({ nombre, precio, categoria, subcategoria, tambien, descripcion, imagen, activo, sinStock });
    res.json({ ok: true, ...resultado });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/productos/orden", requireLogin, async (req, res) => {
  try {
    const { rowNumbers } = req.body || {};
    if (!Array.isArray(rowNumbers) || rowNumbers.length === 0) {
      return res.status(400).json({ error: "Falta la lista de filas en el nuevo orden" });
    }
    await reordenarProductos(rowNumbers);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/productos/:rowNumber", requireLogin, async (req, res) => {
  try {
    const rowNumber = Number(req.params.rowNumber);
    await eliminarProducto(rowNumber);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// --- Categorias y subcategorias ---
app.get("/api/categorias", requireLogin, async (req, res) => {
  try {
    res.json(await getCategorias());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/categorias", requireLogin, async (req, res) => {
  try {
    const { categorias, renombresSub } = req.body || {};
    const resultado = await guardarCategorias(categorias, renombresSub || []);
    res.json({ ok: true, ...resultado });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/portada", requireLogin, async (req, res) => {
  try {
    const texto = await obtenerTextoPortada();
    res.json({ texto });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/portada", requireLogin, async (req, res) => {
  try {
    const { texto } = req.body || {};
    await guardarTextoPortada(texto || "");
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// --- Catalogo PDF ---
app.get("/api/catalogo.pdf", requireLogin, async (req, res) => {
  try {
    const todos = await getProductos();
    const [{ categorias }, textoPortada] = await Promise.all([getCategorias(todos), obtenerTextoPortada()]);
    const productos = todos.filter((p) => p.activo);
    await generarCatalogoPDF(productos, res, { textoPortada, categorias });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

app.use(express.static(path.join(__dirname, "public")));

app.listen(PORT, () => {
  console.log(`Panel Tienda Cuis corriendo en el puerto ${PORT}`);
});
