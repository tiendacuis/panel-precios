const { google } = require("googleapis");

const SPREADSHEET_ID = process.env.GOOGLE_SHEET_ID;
const SHEET_GID = Number(process.env.GOOGLE_SHEET_GID || 0);

// Columnas de productos (sin fila de encabezado):
// A id | B nombre | C precio | D categoria (clave) | E descripcion | F imagen
// G activo | H destacado (ya no se usa) | I sinStock
// J = reservada: J1 guarda el texto de portada del catalogo (no tocar el resto de J)
// K subcategoria
// L "tambien en": categorias extra del producto, separadas por "|". Cada una es
//   "clave" o "clave>Subcategoria" (ej: bombillas|mates>Bombillas)
// Tabla de categorias (columnas M:O, una categoria por fila):
// M clave | N nombre visible | O subcategorias separadas por "|"
const COLUMNS = ["id", "nombre", "precio", "categoria", "descripcion", "imagen", "activo", "destacado", "sinStock"];
const COL_PRODUCTOS_FIN = "I"; // A:I
const COL_SUBCATEGORIA = "K";
const COL_TAMBIEN = "L";
const CELDA_PORTADA = "J1";
const RANGO_CATEGORIAS = { desde: "M", hasta: "O", maxFilas: 300 };

const CATEGORIAS_BASE = [
  { slug: "mates", nombre: "Mates" },
  { slug: "bombillas", nombre: "Bombillas" },
  { slug: "vasos", nombre: "Vasos" },
  { slug: "complementos", nombre: "Materos" },
  { slug: "souvenirs", nombre: "Souvenirs" },
  { slug: "planchas de stickers", nombre: "Planchas de stickers" },
  { slug: "combos", nombre: "Combos" },
];

function getAuth() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("Falta la variable de entorno GOOGLE_SERVICE_ACCOUNT_JSON");
  const credentials = JSON.parse(raw);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
}

async function getSheetsClient() {
  const auth = getAuth();
  return google.sheets({ version: "v4", auth });
}

// Resuelve el nombre real de la hoja (tab) a partir del gid, para no
// tener que pedirselo a mano. Se cachea en memoria para no pegarle
// a la API en cada request.
let cachedSheetName = null;
async function getSheetName(sheets) {
  if (cachedSheetName) return cachedSheetName;
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SPREADSHEET_ID });
  const match = meta.data.sheets.find((s) => s.properties.sheetId === SHEET_GID);
  if (!match) throw new Error(`No se encontro ninguna hoja con gid=${SHEET_GID}`);
  cachedSheetName = match.properties.title;
  return cachedSheetName;
}

function parseTambien(valor) {
  return String(valor || "")
    .split("|")
    .map((x) => x.trim())
    .filter(Boolean);
}

function parseRow(row, rowNumber) {
  const [id, nombre, precio, categoria, descripcion, imagen, activo, destacado, sinStock, , subcategoria, tambien] = row;
  const esTrue = (v) => String(v).trim().toUpperCase() === "TRUE";
  return {
    rowNumber, // fila real en el Sheet (1-based), la usamos para escribir despues
    id: id || "",
    nombre: nombre || "",
    precio: Number(String(precio || "0").replace(/[^0-9.-]/g, "")) || 0,
    categoria: (categoria || "").trim(),
    subcategoria: (subcategoria || "").trim(),
    tambien: parseTambien(tambien),
    descripcion: descripcion || "",
    imagen: imagen || "",
    activo: esTrue(activo),
    destacado: esTrue(destacado),
    sinStock: esTrue(sinStock),
  };
}

async function getProductos() {
  const sheets = await getSheetsClient();
  const sheetName = await getSheetName(sheets);
  const range = `${sheetName}!A1:${COL_TAMBIEN}5000`;
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range,
  });
  const rows = res.data.values || [];
  return rows
    .map((row, idx) => parseRow(row, idx + 1))
    .filter((p) => p.nombre); // ignora filas vacias al final
}

// Actualiza nombre, categoria, precio, imagen y/o activo de una fila puntual.
async function actualizarProducto(rowNumber, { nombre, categoria, subcategoria, tambien, precio, activo, imagen, sinStock }) {
  const sheets = await getSheetsClient();
  const sheetName = await getSheetName(sheets);
  const data = [];

  if (nombre !== undefined) {
    data.push({
      range: `${sheetName}!B${rowNumber}`,
      values: [[nombre]],
    });
  }
  if (precio !== undefined) {
    data.push({
      range: `${sheetName}!C${rowNumber}`,
      values: [[precio]],
    });
  }
  if (categoria !== undefined) {
    data.push({
      range: `${sheetName}!D${rowNumber}`,
      values: [[categoria]],
    });
  }
  if (subcategoria !== undefined) {
    data.push({
      range: `${sheetName}!${COL_SUBCATEGORIA}${rowNumber}`,
      values: [[subcategoria]],
    });
  }
  if (tambien !== undefined) {
    data.push({
      range: `${sheetName}!${COL_TAMBIEN}${rowNumber}`,
      values: [[(Array.isArray(tambien) ? tambien : []).join("|")]],
    });
  }
  if (sinStock !== undefined) {
    data.push({
      range: `${sheetName}!I${rowNumber}`,
      values: [[sinStock ? "TRUE" : "FALSE"]],
    });
  }
  if (imagen !== undefined) {
    data.push({
      range: `${sheetName}!F${rowNumber}`,
      values: [[imagen]],
    });
  }
  if (activo !== undefined) {
    data.push({
      range: `${sheetName}!G${rowNumber}`,
      values: [[activo ? "TRUE" : "FALSE"]],
    });
  }

  if (data.length === 0) return;

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SPREADSHEET_ID,
    requestBody: {
      valueInputOption: "USER_ENTERED",
      data,
    },
  });
}

// Fila A:I de un producto. La subcategoria (K) se escribe aparte para no
// pisar la columna J, donde vive el texto de portada.
function productoARow(p) {
  return [
    p.id,
    p.nombre,
    p.precio,
    p.categoria,
    p.descripcion || "",
    p.imagen || "",
    p.activo ? "TRUE" : "FALSE",
    "FALSE", // destacado ya no se usa: siempre se graba en FALSE
    p.sinStock ? "TRUE" : "FALSE",
  ];
}

// Reescribe el bloque de productos (A:I y K) desde la fila 1, sin tocar J.
async function escribirBloqueProductos(sheets, sheetName, productos, filasAnteriores) {
  const filas = productos.map((p) => productoARow(p));
  const subs = productos.map((p) => [p.subcategoria || "", (p.tambien || []).join("|")]);

  if (filas.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SPREADSHEET_ID,
      requestBody: {
        valueInputOption: "USER_ENTERED",
        data: [
          { range: `${sheetName}!A1:${COL_PRODUCTOS_FIN}${filas.length}`, values: filas },
          { range: `${sheetName}!${COL_SUBCATEGORIA}1:${COL_TAMBIEN}${filas.length}`, values: subs },
        ],
      },
    });
  }

  // Limpia las filas que sobran al final (cuando la lista se acorta)
  if (filasAnteriores > filas.length) {
    await sheets.spreadsheets.values.batchClear({
      spreadsheetId: SPREADSHEET_ID,
      requestBody: {
        ranges: [
          `${sheetName}!A${filas.length + 1}:${COL_PRODUCTOS_FIN}${filasAnteriores}`,
          `${sheetName}!${COL_SUBCATEGORIA}${filas.length + 1}:${COL_TAMBIEN}${filasAnteriores}`,
        ],
      },
    });
  }
}

// Reordena TODA la lista de una vez, segun el array de rowNumbers recibido
// (en el orden visual que dejo el usuario arrastrando filas). Usamos
// rowNumber -no el codigo "id" del producto- porque el id puede repetirse
// entre productos (viene del Excel viejo) y eso pisaba datos al reordenar.
// Reescribe el bloque completo A:I (+K), asi que de paso limpia cualquier
// "destacado" viejo que estuviera interfiriendo con el orden en el sitio.
async function reordenarProductos(rowNumbers) {
  const sheets = await getSheetsClient();
  const sheetName = await getSheetName(sheets);
  const productos = await getProductos();

  if (rowNumbers.length !== productos.length) {
    throw new Error("La lista de orden no coincide con la cantidad de productos");
  }

  const porFila = new Map(productos.map((p) => [p.rowNumber, p]));
  const filas = rowNumbers.map((rowNumber) => {
    const p = porFila.get(Number(rowNumber));
    if (!p) throw new Error(`No se encontro la fila ${rowNumber} (¿se modifico la lista mientras se reordenaba?)`);
    return p;
  });

  await escribirBloqueProductos(sheets, sheetName, filas, productos.length);
}

// Agrega un producto nuevo al final de la lista.
async function agregarProducto({ nombre, precio, categoria, subcategoria, tambien, descripcion, imagen, activo, sinStock }) {
  const sheets = await getSheetsClient();
  const sheetName = await getSheetName(sheets);
  const productos = await getProductos();

  const maxId = productos.reduce((max, p) => {
    const n = Number(p.id);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  const nuevoId = maxId + 1;

  // Fila siguiente a la ultima con producto. No usamos "append" porque la
  // tabla de categorias (M:O) y el texto de portada (J1) confunden la
  // deteccion automatica de donde termina la tabla.
  const ultimaFila = productos.reduce((max, p) => Math.max(max, p.rowNumber), 0);
  const fila = ultimaFila + 1;

  const row = productoARow({
    id: nuevoId,
    nombre: nombre || "",
    precio: precio || 0,
    categoria: categoria || "",
    descripcion: descripcion || "",
    imagen: imagen || "",
    activo: activo !== false,
    sinStock: !!sinStock,
  });

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SPREADSHEET_ID,
    requestBody: {
      valueInputOption: "USER_ENTERED",
      data: [
        { range: `${sheetName}!A${fila}:${COL_PRODUCTOS_FIN}${fila}`, values: [row] },
        { range: `${sheetName}!${COL_SUBCATEGORIA}${fila}:${COL_TAMBIEN}${fila}`, values: [[subcategoria || "", (Array.isArray(tambien) ? tambien : []).join("|")]] },
      ],
    },
  });

  return { id: nuevoId, rowNumber: fila };
}

// Texto libre para la portada del catalogo PDF (subtitulo, promo, lo que sea).
// Se guarda en una celda del mismo Sheet, fuera de las columnas de productos.
async function obtenerTextoPortada() {
  const sheets = await getSheetsClient();
  const sheetName = await getSheetName(sheets);
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: `${sheetName}!${CELDA_PORTADA}`,
    });
    return res.data.values?.[0]?.[0] || "";
  } catch (err) {
    return "";
  }
}

async function guardarTextoPortada(texto) {
  const sheets = await getSheetsClient();
  const sheetName = await getSheetName(sheets);
  await sheets.spreadsheets.values.update({
    spreadsheetId: SPREADSHEET_ID,
    range: `${sheetName}!${CELDA_PORTADA}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [[texto || ""]] },
  });
}

// Elimina un producto definitivamente: reescribe la lista sin esa fila
// y limpia la fila sobrante que queda al final (para no dejar datos viejos).
async function eliminarProducto(rowNumber) {
  const sheets = await getSheetsClient();
  const sheetName = await getSheetName(sheets);
  const productos = await getProductos();

  const restantes = productos.filter((p) => p.rowNumber !== Number(rowNumber));
  if (restantes.length === productos.length) {
    throw new Error("Producto no encontrado");
  }

  const ultimaFila = productos.reduce((max, p) => Math.max(max, p.rowNumber), 0);
  await escribirBloqueProductos(sheets, sheetName, restantes, ultimaFila);
}

// ---------------------------------------------------------------------------
// Categorias y subcategorias
// ---------------------------------------------------------------------------

function slugCategoria(nombre) {
  return String(nombre || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function limpiarSubs(subs) {
  const vistos = new Set();
  const out = [];
  for (const raw of Array.isArray(subs) ? subs : []) {
    const sub = String(raw || "").replace(/[|\n\r]/g, " ").trim();
    if (sub && !vistos.has(sub.toLowerCase())) {
      vistos.add(sub.toLowerCase());
      out.push(sub);
    }
  }
  return out;
}

// Categorias "armadas" a partir de los productos, para la primera vez que se
// abre el editor (cuando la tabla todavia no existe en el Sheet).
function categoriasPorDefecto(productos) {
  const usadas = new Set(productos.map((p) => p.categoria).filter(Boolean));
  const lista = CATEGORIAS_BASE.filter((c) => usadas.has(c.slug)).map((c) => ({ ...c, subs: [] }));
  const conocidas = new Set(CATEGORIAS_BASE.map((c) => c.slug));
  usadas.forEach((slug) => {
    if (!conocidas.has(slug)) lista.push({ slug, nombre: slug, subs: [] });
  });
  // subcategorias que ya tengan productos (por si se cargaron a mano en la columna K)
  for (const p of productos) {
    const cat = lista.find((c) => c.slug === p.categoria);
    if (cat && p.subcategoria && !cat.subs.includes(p.subcategoria)) cat.subs.push(p.subcategoria);
  }
  return lista;
}

// Devuelve { categorias, guardadas }. Si "guardadas" es false, la tabla todavia
// no existe en el Sheet y la lista es la sugerida segun los productos.
async function getCategorias(productosOpt) {
  const sheets = await getSheetsClient();
  const sheetName = await getSheetName(sheets);
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range: `${sheetName}!${RANGO_CATEGORIAS.desde}1:${RANGO_CATEGORIAS.hasta}${RANGO_CATEGORIAS.maxFilas}`,
  });
  const filas = res.data.values || [];
  const categorias = filas
    .map(([slug, nombre, subs]) => ({
      slug: String(slug || "").trim(),
      nombre: String(nombre || "").trim(),
      subs: limpiarSubs(String(subs || "").split("|")),
    }))
    .filter((c) => c.slug)
    .map((c) => ({ ...c, nombre: c.nombre || c.slug }));

  if (categorias.length > 0) return { categorias, guardadas: true };
  const productos = productosOpt || (await getProductos());
  return { categorias: categoriasPorDefecto(productos), guardadas: false };
}

// Guarda la tabla completa de categorias. `renombresSub` es una lista de
// { categoria, de, a }: al renombrar una subcategoria se actualizan tambien
// los productos que la usan. No deja borrar una categoria o subcategoria que
// todavia tenga productos.
async function guardarCategorias(categoriasEntrada, renombresSub = []) {
  const sheets = await getSheetsClient();
  const sheetName = await getSheetName(sheets);
  const productos = await getProductos();

  if (!Array.isArray(categoriasEntrada) || categoriasEntrada.length === 0) {
    throw new Error("Tiene que haber al menos una categoría");
  }

  // Normaliza y asigna claves (slug) a las nuevas
  const usados = new Set();
  const categorias = categoriasEntrada.map((c) => {
    const nombre = String(c.nombre || "").trim();
    if (!nombre) throw new Error("Hay una categoría sin nombre");
    let slug = String(c.slug || "").trim();
    if (!slug) {
      const base = slugCategoria(nombre) || "categoria";
      slug = base;
      let n = 2;
      while (usados.has(slug) || categoriasEntrada.some((o) => o !== c && String(o.slug || "").trim() === slug)) {
        slug = `${base}-${n++}`;
      }
    }
    if (usados.has(slug)) throw new Error(`La clave "${slug}" está repetida`);
    usados.add(slug);
    return { slug, nombre, subs: limpiarSubs(c.subs) };
  });

  // Renombres de subcategorias -> mapa por categoria
  const mapaRenombres = new Map();
  for (const r of renombresSub) {
    if (!r || !r.categoria || !r.de || !r.a) continue;
    mapaRenombres.set(`${r.categoria}\u0000${r.de}`, String(r.a).trim());
  }

  // Valida que no queden productos huerfanos y calcula los cambios a la columna K
  const cambiosSub = [];
  const cambiosTambien = [];
  const huerfanos = [];
  for (const p of productos) {
    // categorias extra ("tambien en")
    if (p.tambien.length > 0) {
      let cambio = false;
      const nuevas = [];
      for (const entrada of p.tambien) {
        const [slug, ...resto] = entrada.split(">");
        const sub = resto.join(">").trim();
        const catExtra = categorias.find((c) => c.slug === slug.trim());
        if (!catExtra) {
          huerfanos.push(`"${p.nombre}" también está en la categoría "${slug}"`);
          continue;
        }
        if (!sub) {
          nuevas.push(catExtra.slug);
          continue;
        }
        const nuevaSub = mapaRenombres.get(`${catExtra.slug}\u0000${sub}`) || sub;
        if (!catExtra.subs.includes(nuevaSub)) {
          huerfanos.push(`"${p.nombre}" también está en ${catExtra.nombre} › ${sub}`);
          continue;
        }
        if (nuevaSub !== sub) cambio = true;
        nuevas.push(`${catExtra.slug}>${nuevaSub}`);
      }
      if (cambio) cambiosTambien.push({ rowNumber: p.rowNumber, valor: nuevas.join("|") });
    }

    if (!p.categoria) continue;
    const cat = categorias.find((c) => c.slug === p.categoria);
    if (!cat) {
      huerfanos.push(`"${p.nombre}" usa la categoría "${p.categoria}"`);
      continue;
    }
    if (!p.subcategoria) continue;
    const nueva = mapaRenombres.get(`${p.categoria}\u0000${p.subcategoria}`) || p.subcategoria;
    if (!cat.subs.includes(nueva)) {
      huerfanos.push(`"${p.nombre}" usa la subcategoría "${p.subcategoria}" de ${cat.nombre}`);
      continue;
    }
    if (nueva !== p.subcategoria) cambiosSub.push({ rowNumber: p.rowNumber, valor: nueva });
  }
  if (huerfanos.length > 0) {
    const ejemplo = huerfanos.slice(0, 3).join("; ");
    const resto = huerfanos.length > 3 ? ` (y ${huerfanos.length - 3} más)` : "";
    throw new Error(`No se puede quitar algo que todavía tiene productos: ${ejemplo}${resto}. Cambialos primero.`);
  }

  // 1) productos con subcategoria renombrada (principal y "tambien en")
  if (cambiosSub.length > 0 || cambiosTambien.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SPREADSHEET_ID,
      requestBody: {
        valueInputOption: "USER_ENTERED",
        data: [
          ...cambiosSub.map((c) => ({ range: `${sheetName}!${COL_SUBCATEGORIA}${c.rowNumber}`, values: [[c.valor]] })),
          ...cambiosTambien.map((c) => ({ range: `${sheetName}!${COL_TAMBIEN}${c.rowNumber}`, values: [[c.valor]] })),
        ],
      },
    });
  }

  // 2) tabla de categorias
  const { desde, hasta, maxFilas } = RANGO_CATEGORIAS;
  await sheets.spreadsheets.values.clear({
    spreadsheetId: SPREADSHEET_ID,
    range: `${sheetName}!${desde}1:${hasta}${maxFilas}`,
  });
  await sheets.spreadsheets.values.update({
    spreadsheetId: SPREADSHEET_ID,
    range: `${sheetName}!${desde}1:${hasta}${categorias.length}`,
    valueInputOption: "RAW",
    requestBody: { values: categorias.map((c) => [c.slug, c.nombre, c.subs.join("|")]) },
  });

  return { categorias };
}

module.exports = { getProductos, actualizarProducto, reordenarProductos, agregarProducto, eliminarProducto, obtenerTextoPortada, guardarTextoPortada, getCategorias, guardarCategorias, COLUMNS };
