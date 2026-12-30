const PDFDocument = require("pdfkit");

// Paleta tomada directo del sitio (app/catalogo/page.tsx)
const COLORS = {
  bg: "#FAF8F5",
  texto: "#1A1A1A",
  textoSuave: "#6b6b6b",
  borde: "#E8E4DB",
  naranja: "#E8673A",
  naranjaOscuro: "#C4522C",
  navy: "#2D2B45",
  verde: "#9BA88D",
};

async function fetchImagenBuffer(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const arrayBuffer = await res.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch (err) {
    return null;
  }
}

function drawHeader(doc, pageWidth) {
  doc.rect(0, 0, pageWidth, 70).fill(COLORS.navy);
  doc
    .fillColor("#FFFFFF")
    .fontSize(16)
    .font("Helvetica-Bold")
    .text("TIENDA CUIS", 40, 26, { characterSpacing: 3 });
  doc
    .fontSize(8)
    .font("Helvetica")
    .fillColor(COLORS.verde)
    .text("MAYORISTA DE MATES Y ARTICULOS REGIONALES", 40, 46, { characterSpacing: 1.5, lineBreak: false });
}

function drawCategoriaHeader(doc, pageWidth, label) {
  const barHeight = 26;
  const startY = doc.y;
  doc.rect(40, startY, pageWidth - 80, barHeight).fill(COLORS.navy);
  doc
    .fillColor("#FFFFFF")
    .fontSize(11)
    .font("Helvetica-Bold")
    .text(label.toUpperCase(), 52, startY + 8, { characterSpacing: 1.5, lineBreak: false });
  doc.y = startY + barHeight + 18;
}

const ALTO_SUBHEADER = 30;

function drawSubcategoriaHeader(doc, pageWidth, y, nombre) {
  doc.rect(40, y + 1, 3, 14).fill(COLORS.naranja);
  doc
    .fillColor(COLORS.navy)
    .font("Helvetica-Bold")
    .fontSize(10)
    .text(nombre.toUpperCase(), 50, y + 3, { characterSpacing: 1.2, lineBreak: false });
  doc
    .moveTo(40, y + 20)
    .lineTo(pageWidth - 40, y + 20)
    .lineWidth(0.5)
    .stroke(COLORS.borde);
}

async function generarCatalogoPDF(productos, res, opciones = {}) {
  const { textoPortada = "", categorias = [] } = opciones;
  const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
  const pageWidth = doc.page.width;

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", 'attachment; filename="catalogo-tiendacuis.pdf"');
  doc.pipe(res);

  // --- Portada ---
  doc.rect(0, 0, pageWidth, doc.page.height).fill(COLORS.bg);
  doc.rect(0, 0, pageWidth, 200).fill(COLORS.navy);
  doc
    .fillColor("#FFFFFF")
    .font("Helvetica-Bold")
    .fontSize(30)
    .text("TIENDA CUIS", 40, 90, { characterSpacing: 4 });
  doc
    .fontSize(11)
    .font("Helvetica")
    .fillColor(COLORS.verde)
    .text("MAYORISTA DE MATES Y ARTICULOS REGIONALES", 40, 130, { characterSpacing: 2 });

  doc
    .font("Helvetica")
    .fontSize(11)
    .fillColor(COLORS.textoSuave)
    .text(`Actualizado el ${new Date().toLocaleDateString("es-AR")}`, 40, 230);

  let yContacto = 265;
  if (textoPortada && textoPortada.trim()) {
    doc.font("Helvetica").fontSize(11).fillColor(COLORS.texto);
    const anchoTexto = pageWidth - 80;
    const alturaTexto = doc.heightOfString(textoPortada, { width: anchoTexto });
    doc.text(textoPortada, 40, 255, { width: anchoTexto });
    yContacto = 255 + alturaTexto + 20;
  }

  doc
    .fontSize(10)
    .fillColor(COLORS.naranja)
    .font("Helvetica-Bold")
    .text("WhatsApp: 11 2325 1963", 40, yContacto)
    .fillColor(COLORS.textoSuave)
    .font("Helvetica")
    .text("www.tiendacuis.com  ·  Solo venta mayorista", 40, yContacto + 16);

  // --- Agrupar por categoria (orden y nombres definidos en el panel) ---
  const porCategoria = {};
  productos.forEach((p) => {
    const cat = p.categoria || "otros";
    if (!porCategoria[cat]) porCategoria[cat] = [];
    porCategoria[cat].push(p);
  });

  const conocidas = new Set(categorias.map((c) => c.slug));
  const listaCategorias = [
    ...categorias.filter((c) => porCategoria[c.slug]),
    ...Object.keys(porCategoria)
      .filter((slug) => !conocidas.has(slug))
      .map((slug) => ({ slug, nombre: slug === "otros" ? "Otros" : slug, subs: [] })),
  ];

  const colWidth = (pageWidth - 80 - 24) / 2; // 2 columnas con gap de 24
  const imgHeight = 130;
  const cardHeight = imgHeight + 60;
  const limiteInferior = doc.page.height - 50;

  const estado = { col: 0, startY: 0 };

  function nuevaPagina() {
    doc.addPage();
    doc.rect(0, 0, pageWidth, doc.page.height).fill(COLORS.bg);
    drawHeader(doc, pageWidth);
    estado.startY = 95;
    estado.col = 0;
  }

  function cerrarFila() {
    if (estado.col > 0) {
      estado.col = 0;
      estado.startY += cardHeight + 16;
    }
  }

  async function dibujarProductos(items) {
    for (const p of items) {
      if (estado.startY + cardHeight > limiteInferior) nuevaPagina();

      const x = 40 + estado.col * (colWidth + 24);
      const y = estado.startY;

      doc.roundedRect(x, y, colWidth, cardHeight, 3).lineWidth(0.75).stroke(COLORS.borde);

      const imgBuffer = await fetchImagenBuffer(p.imagen);
      if (imgBuffer) {
        try {
          doc.image(imgBuffer, x + 8, y + 8, {
            fit: [colWidth - 16, imgHeight - 12],
            align: "center",
            valign: "center",
          });
        } catch (e) {
          // imagen corrupta o formato no soportado; seguimos sin ella
        }
      }

      doc
        .fillColor(COLORS.texto)
        .font("Helvetica-Bold")
        .fontSize(9)
        .text(p.nombre, x + 10, y + imgHeight + 4, { width: colWidth - 20, height: 26, ellipsis: true });

      doc
        .fillColor(COLORS.navy)
        .font("Helvetica-Bold")
        .fontSize(11)
        .text(`$${p.precio.toLocaleString("es-AR")}`, x + 10, y + imgHeight + 32, { width: colWidth - 20 });

      estado.col++;
      if (estado.col > 1) {
        estado.col = 0;
        estado.startY += cardHeight + 16;
      }
    }
    cerrarFila();
  }

  for (const categoria of listaCategorias) {
    doc.addPage();
    doc.rect(0, 0, pageWidth, doc.page.height).fill(COLORS.bg);
    drawHeader(doc, pageWidth);
    doc.y = 95;
    drawCategoriaHeader(doc, pageWidth, categoria.nombre || categoria.slug || "Otros");
    estado.startY = doc.y;
    estado.col = 0;

    const items = porCategoria[categoria.slug];
    const subsDeclaradas = categoria.subs || [];

    // Bloques: primero los que no tienen subcategoria, despues cada subcategoria en el orden del panel
    const sinSub = items.filter((p) => !p.subcategoria);
    const conSubDeclarada = subsDeclaradas
      .map((sub) => ({ sub, items: items.filter((p) => p.subcategoria === sub) }))
      .filter((b) => b.items.length > 0);
    const subsHuerfanas = [...new Set(items.map((p) => p.subcategoria).filter((s) => s && !subsDeclaradas.includes(s)))];
    const conSubHuerfana = subsHuerfanas.map((sub) => ({ sub, items: items.filter((p) => p.subcategoria === sub) }));

    if (sinSub.length > 0) await dibujarProductos(sinSub);

    for (const bloque of [...conSubDeclarada, ...conSubHuerfana]) {
      if (estado.startY + ALTO_SUBHEADER + cardHeight > limiteInferior) nuevaPagina();
      drawSubcategoriaHeader(doc, pageWidth, estado.startY, bloque.sub);
      estado.startY += ALTO_SUBHEADER;
      await dibujarProductos(bloque.items);
    }
  }

  // --- Numeracion de paginas ---
  // Ojo: escribir muy cerca del margen inferior hace que pdfkit
  // dispare una pagina nueva "por overflow". Nos quedamos bien
  // adentro del margen y anulamos el margen inferior al vuelo.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    const bottomMarginOriginal = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .fontSize(8)
      .fillColor(COLORS.textoSuave)
      .text(`${i + 1} / ${range.count}`, 40, doc.page.height - 45, {
        width: pageWidth - 80,
        align: "center",
        lineBreak: false,
      });
    doc.page.margins.bottom = bottomMarginOriginal;
  }

  doc.end();
}

module.exports = { generarCatalogoPDF };
