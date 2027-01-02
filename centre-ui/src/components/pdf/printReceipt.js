import { Fragment, isValidElement } from 'react'
import { PDF_FONT_FAMILY } from './pdfStyles'

// Impression d'un reçu (ThermalReceipt.jsx) sur l'imprimante à rouleau.
//
// Le reçu est imprimé en page web, pas en PDF. Un PDF est un « dessin » que
// Chrome réduit puis CENTRE sur la feuille réglée dans l'imprimante : sur un
// rouleau 80 × 297 mm, le reçu sortait avec presque 10 cm de papier blanc
// au-dessus. Une page web commence toujours en haut de la feuille, quelle que
// soit sa longueur.
//
// Le modèle reste unique : les composants du reçu PDF sont traduits ici en HTML.

// Zone imprimable du rouleau : 72 mm sur 80. Le reçu est dessiné sur 80 mm.
const SCALE = 72 / 80
const TAGS = { PAGE: 'section', VIEW: 'div', TEXT: 'div', IMAGE: 'img' }
const UNITLESS = new Set(['flex', 'fontWeight', 'lineHeight'])
const SIDES = {
  marginVertical: ['marginTop', 'marginBottom'],
  paddingVertical: ['paddingTop', 'paddingBottom'],
  paddingHorizontal: ['paddingLeft', 'paddingRight'],
}

function applyStyle(node, style) {
  for (const [name, value] of Object.entries(Object.assign({}, ...[style].flat(Infinity)))) {
    const css = typeof value === 'number' && !UNITLESS.has(name) ? `${value * SCALE}pt` : String(value)
    for (const property of SIDES[name] || [name]) node.style[property] = css
  }
}

function append(parent, element) {
  if (element === null || element === undefined || typeof element === 'boolean') return
  if (Array.isArray(element)) {
    element.forEach((child) => append(parent, child))
    return
  }
  if (!isValidElement(element)) {
    parent.append(String(element))
    return
  }
  const { type, props } = element
  if (typeof type === 'function') {
    append(parent, type(props))
    return
  }
  if (type === Fragment || type === 'DOCUMENT') {
    append(parent, props.children)
    return
  }
  if (!TAGS[type]) throw new Error(`Élément de reçu non imprimable : ${String(type)}`)
  const node = parent.ownerDocument.createElement(TAGS[type])
  if (type === 'TEXT') node.className = 'text'
  applyStyle(node, props.style)
  if (type === 'IMAGE') node.src = new URL(props.src, window.location.origin).href
  else append(node, props.children)
  parent.append(node)
}

// @page sans `size` : la feuille reste celle de l'imprimante. Marge nulle : ni
// bord ajouté, ni date et adresse du site imprimées par le navigateur.
const pageCss = () => `
  ${[['Regular', 400], ['Bold', 700]].map(([file, weight]) => `@font-face {
    font-family: '${PDF_FONT_FAMILY}';
    font-weight: ${weight};
    src: url('${window.location.origin}/fonts/NotoSansArabic-${file}.ttf');
  }`).join('\n')}
  @page { margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  section { width: 72mm; max-width: 100%; margin: 0 auto; }
  section + section { break-before: page; }
  div { display: flex; flex-direction: column; min-width: 0; }
  div.text { display: block; white-space: pre-wrap; overflow-wrap: anywhere; }
  img { object-fit: contain; }
`

export function receiptHtml(documentElement) {
  const doc = document.implementation.createHTMLDocument('Reçu')
  const style = doc.createElement('style')
  style.textContent = pageCss()
  doc.head.append(style)
  append(doc.body, documentElement)
  return `<!doctype html>${doc.documentElement.outerHTML}`
}

// Iframe de la dernière impression. On ne la retire qu'à l'impression suivante :
// la supprimer pendant que la boîte d'impression est ouverte annulerait le
// travail dans certains navigateurs.
let printFrame = null

// Ouvre la boîte d'impression du navigateur sur un ou plusieurs reçus (un par
// feuille, l'imprimante coupant entre chacun).
export async function printReceipt(documentElement) {
  const html = receiptHtml(documentElement)
  printFrame?.remove()

  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:80mm;height:200mm;border:0;opacity:0'
  printFrame = frame
  // `load` attend le logo ; la police, elle, se demande à part.
  await new Promise((resolve, reject) => {
    frame.onload = resolve
    frame.onerror = () => reject(new Error("Le reçu n'a pas pu être chargé pour l'impression."))
    frame.srcdoc = html
    document.body.appendChild(frame)
  })
  const { fonts } = frame.contentDocument
  // Sans la police, le reçu s'imprime quand même avec celle du système.
  await Promise.all([400, 700].map((weight) => fonts.load(`${weight} 10pt '${PDF_FONT_FAMILY}'`))).catch(console.error)

  frame.contentWindow.focus()
  frame.contentWindow.print()
}
