/* =====================================================================
   liq-buchungen.js – woraus sich die Zahlen der Tabellen ergeben

   Eine Zelle der Liquiditätsplanung ist die Summe der zugeordneten
   Bankbuchungen – oder der Wert, der von Hand eingetragen wurde. Von Hand
   gesetzte Werte liegen getrennt in lq.manuell["zeile|monat"] = { v, f } und
   haben Vorrang; f ist die Formel, falls eine eingegeben wurde.
   Diese Datei baut die Tabellen daraus auf und zeigt beim Klick auf eine
   Zelle die Buchungen samt Eingabefeld.
   Genutzt von portfolio-uebersicht.html und immobilie.html.
   ===================================================================== */
(function () {
  'use strict'

  var WEITERE = ['grundsteuer', 'weitereAusgaben', 'nebenkostenabrechnung']
  var buchungen = [], geladen = false

  function esc (s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  }
  function zahl (n) { return Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
  function klasse (n) { return n < -0.004 ? 'neg' : 'pos' }

  // Zählt die Kategorie zum „CF Wohnung"?
  function imCf (k) { return k === 'miete' || k === 'weitereMiete' || /^(hausgeld|bankrate)\d?$/.test(k) }

  /* Mit welchem Betrag fließt eine Buchung in eine Zeile ein? null = gar nicht */
  function anteil (b, zeile) {
    var k = b.kategorie, a = b.aufteilung || {}, vz = b.betrag < 0 ? -1 : 1, m
    var adm = b.immobilie_id === 'administrativ'
    if (zeile === 'guthaben') return b.betrag
    if (zeile === 'cf') return !adm && imCf(k) ? b.betrag : null
    // In der Gesamttabelle zählen administrative Ausgaben zu „Weitere Ausgaben"
    if (adm && k === 'ausgaben' && (zeile === 'weitereAusgaben' || zeile === '_weitere')) return b.betrag
    if (zeile === '_weitere') return WEITERE.indexOf(k) !== -1 ? b.betrag : null
    if (zeile === k) return b.betrag
    var teil = null
    if ((zeile === 'nkm' || zeile === 'nk') && k === 'miete') teil = a[zeile]
    else if ((m = zeile.match(/^(zins|tilgung)(\d?)$/)) && k === 'bankrate' + m[2]) teil = a[m[1]]
    else if ((m = zeile.match(/^(hausgeld\d?)_(\w+)$/)) && k === m[1]) teil = a[m[2]]
    return Number(teil) ? vz * Number(teil) : null
  }

  function rund (n) { return Math.round(n * 100) / 100 }

  // Aus welchen einzelnen Zellen besteht eine Zeile?
  function reihe (basis, max) {
    var o = []
    for (var n = 1; n <= max; n++) o.push(window.IECalc.dKey(basis, n))
    return o
  }
  function blaetter (zeile, adm) {
    var C = window.IECalc, m
    if (adm) {
      if (zeile === 'guthaben') return ['einzahlungEk', 'ausgaben']
      if (zeile === 'weitereAusgaben' || zeile === '_weitere') return ['ausgaben']
      return zeile === 'einzahlungEk' || zeile === 'ausgaben' ? [zeile] : []
    }
    if (zeile === 'miete') return ['nkm', 'nk']
    if ((m = zeile.match(/^bankrate(\d?)$/))) return ['zins' + m[1], 'tilgung' + m[1]]
    if (zeile === '_weitere') return WEITERE.slice()
    var cf = ['nkm', 'nk', 'weitereMiete'].concat(reihe('hausgeld', C.HAUSGELD_MAX), reihe('zins', C.DARLEHEN_MAX), reihe('tilgung', C.DARLEHEN_MAX))
    if (zeile === 'cf') return cf
    if (zeile === 'guthaben') return cf.concat(['einzahlungEk', 'einzahlungFk', 'kaufpreis', 'ausgabe'], WEITERE)
    return zeile === 'ausgaben' ? [] : [zeile]
  }
  // Zu welcher Buchungskategorie gehört eine Zelle?
  function kategorieVon (z) {
    if (z === 'nkm' || z === 'nk') return 'miete'
    return z.replace(/^(zins|tilgung)(\d?)$/, 'bankrate$2')
  }
  // Miete, Darlehen und Hausgeld gelten erst mit vollständiger Aufteilung als gebucht
  var TEILE = { miete: ['nkm', 'nk'], bankrate: ['zins', 'tilgung'], hausgeld: ['umlegbar', 'nicht', 'ruecklage'] }
  function aufgeteilt (b) {
    var t = TEILE[String(b.kategorie || '').replace(/\d$/, '')], a = b.aufteilung
    if (!t) return true
    if (!a || a.pruefen) return false
    return Math.abs(t.reduce(function (s, k) { return s + (Number(a[k]) || 0) }, 0) - Math.abs(b.betrag)) < 0.006
  }
  function zugeordnet (b) { return !!(!b.ignoriert && b.immobilie_id && b.kategorie && b.monat && aufgeteilt(b)) }

  /* Tabelle einer Immobilie aufbauen: Buchungen summieren, dann die von Hand
     gesetzten Werte darüberlegen. p liefert Kennung und Übernahmestichtag. */
  function aufbauen (p, lq) {
    var C = window.IECalc
    var neu = { cells: {}, bankBuchungen: {}, hausgeldTeile: {}, importedCells: {} }
    var plus = function (ziel, a, b, w) { if (!ziel[a]) ziel[a] = {}; ziel[a][b] = rund((ziel[a][b] || 0) + w) }
    buchungen.forEach(function (b) {
      if (!zugeordnet(b) || String(b.immobilie_id) !== String(p.id)) return
      var teile = blaetter(b.kategorie)
      teile.forEach(function (z) {
        var w = anteil(b, z)
        if (w === null) return
        plus(neu.cells, z, b.monat, w)
        neu.importedCells[z + '|' + b.monat] = true
      })
      if (teile.length > 1) plus(neu.bankBuchungen, b.monat, b.kategorie, b.betrag)
      neu.importedCells[b.kategorie + '|' + b.monat] = true
      if (/^hausgeld\d?$/.test(b.kategorie) && b.aufteilung) {
        ;['umlegbar', 'nicht', 'ruecklage'].forEach(function (k) {
          plus(neu.hausgeldTeile, b.kategorie + '|' + b.monat, k, anteil(b, b.kategorie + '_' + k) || 0)
        })
      }
    })
    Object.keys(lq.manuell || {}).forEach(function (k) {
      var t = k.split('|')
      if (!neu.cells[t[0]]) neu.cells[t[0]] = {}
      neu.cells[t[0]][t[1]] = Number(lq.manuell[k].v) || 0
      neu.importedCells[k] = true
      neu.importedCells[kategorieVon(t[0]) + '|' + t[1]] = true
      delete neu.hausgeldTeile[k]
    })
    Object.assign(lq, neu)
    // So viele Darlehen, wie belegt sind, mindestens die angelegten
    var n = Math.max(1, Number(lq.darlehenMin) || Number((lq.archiv || {}).darlehen) || 1)
    for (var i = C.DARLEHEN_MAX; i > n; i--) if (neu.cells[C.dKey('zins', i)] || neu.cells[C.dKey('tilgung', i)]) n = i
    lq.darlehen = Math.min(C.DARLEHEN_MAX, n)
    var z = C.planZeitraum(Object.assign({}, p, { liquiditaet: lq }))
    lq.startMonth = z.start; lq.monthCount = z.count
  }
  // Dasselbe für die Tabelle „Administrativ" (portfolio_overview.administrativ)
  function aufbauenAdm (a) {
    a.einzahlungEk = {}; a.ausgaben = {}
    buchungen.forEach(function (b) {
      if (zugeordnet(b) && b.immobilie_id === 'administrativ' && a[b.kategorie]) a[b.kategorie][b.monat] = rund((a[b.kategorie][b.monat] || 0) + b.betrag)
    })
    Object.keys(a.manuell || {}).forEach(function (k) {
      var t = k.split('|')
      if (a[t[0]]) a[t[0]][t[1]] = Number(a.manuell[k].v) || 0
    })
  }
  // Werte von Hand merken: { zeile: { v, f } } – null nimmt den Eintrag zurück
  function eintragen (ziel, monat, werte) {
    if (!ziel.manuell) ziel.manuell = {}
    Object.keys(werte).forEach(function (z) {
      if (werte[z]) ziel.manuell[z + '|' + monat] = werte[z]
      else delete ziel.manuell[z + '|' + monat]
    })
  }

  // ── Eingaben lesen ────────────────────────────────────────────
  function deZahl (s) {
    if (s.indexOf(',') !== -1) s = s.replace(/\./g, '').replace(',', '.')
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '')
    return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN
  }
  // In diesen Zeilen steht Geld, das abfließt
  function istAusgabe (z) { return /^(hausgeld|zins|tilgung)\d?$/.test(z) || ['kaufpreis', 'ausgabe', 'grundsteuer', 'weitereAusgaben', 'ausgaben'].indexOf(z) !== -1 }
  /* „320", „-320,50" oder „=320+45,50". Ergebnis { v, f }, null bei leerem
     Feld, undefined bei unlesbarer Eingabe. Ausgaben brauchen kein Minus;
     ein vorangestelltes Plus lässt sie positiv (Erstattung). */
  function lesen (roh, zeile) {
    var t = String(roh || '').replace(/[\s€]/g, '').replace(/[−–]/g, '-')
    if (!t) return null
    var formel = t[0] === '=', aus = formel ? t.slice(1) : t, v
    if (formel) {
      if (!aus || !/^[-+*/().,\d]+$/.test(aus)) return undefined
      try { v = Function('"use strict";return (' + aus.replace(/\d[\d.,]*/g, function (x) { return String(deZahl(x)) }) + ')')() } catch (e) { return undefined }
    } else {
      var m = aus.match(/^([-+]?)([\d.,]+)$/)
      if (!m) return undefined
      v = deZahl(m[2]) * (m[1] === '-' ? -1 : 1)
    }
    if (typeof v !== 'number' || !isFinite(v)) return undefined
    if (istAusgabe(zeile) && v > 0 && aus[0] !== '+') v = -v
    v = rund(v)
    return formel ? { v: v, f: String(roh).trim() } : { v: v }
  }

  /* Welche Zahl einer Zeile wird gezeigt? Nur Gebuchtes oder von Hand
     Eingetragenes – alles andere bleibt frei.
     Das kumulierte Guthaben läuft vom ersten gebuchten bis zum laufenden Monat. */
  function sichtbar (zeile, monat, wert, gebucht) {
    if (gebucht[monat]) return zeile === 'cf' || zeile === 'guthaben' || Math.abs(wert || 0) > 0.004
    if (zeile !== 'guthaben') return false
    var monate = Object.keys(gebucht).sort()
    return monate.length > 0 && monat > monate[0] && monat <= window.IECalc.jetztMonat()
  }
  // Monate mit mindestens einer Buchung, aus der Liquiditätsplanung einer Immobilie
  function gebuchteMonate (lq) {
    var o = {}
    Object.keys((lq && lq.importedCells) || {}).forEach(function (k) { o[k.split('|')[1]] = true })
    return o
  }

  async function laden (sb, propId) {
    var alle = []
    for (var von = 0; ; von += 1000) {
      var r = await sb.from('bank_buchungen').select('*').eq('immobilie_id', String(propId))
        .order('datum', { ascending: true }).order('id', { ascending: true }).range(von, von + 999)
      if (r.error) throw r.error
      alle = alle.concat(r.data)
      if (r.data.length < 1000) break
    }
    buchungen = alle.map(function (b) { b.betrag = Number(b.betrag); return b })
    geladen = true
  }

  // ── Fenster mit den Buchungen ─────────────────────────────────
  var fenster = null, abschluss = null, bleibt = false
  function zu () {
    if (!fenster) return
    fenster.remove(); fenster = null; abschluss = null
    document.removeEventListener('pointerdown', aussen, true)
    document.removeEventListener('keydown', taste, true)
    document.removeEventListener('scroll', rollen, true)
  }
  // Klick daneben: eine geänderte Eingabe wird übernommen, sonst nur geschlossen
  function aussen (e) { if (fenster && !fenster.contains(e.target)) { if (abschluss) abschluss(true); else zu() } }
  function taste (e) { if (e.key === 'Escape') { e.stopPropagation(); zu() } }
  function rollen (e) { if (fenster && !bleibt && !fenster.contains(document.activeElement) && e.target !== fenster && !fenster.contains(e.target)) zu() }

  // Fenster an seinen Anker setzen und Schließen verdrahten
  function platzieren (anker) {
    var a = anker.getBoundingClientRect(), f = fenster.getBoundingClientRect()
    var x = Math.min(Math.max(8, a.right - f.width), window.innerWidth - f.width - 8)
    // Eingebettet zählt der Ausschnitt, der im Hauptfenster gerade zu sehen ist
    var oben = 8, unten = window.innerHeight - 8
    try {
      var r = window.frameElement && window.frameElement.getBoundingClientRect()
      if (r) { oben = Math.max(oben, 72 - r.top); unten = Math.min(unten, window.parent.innerHeight - r.top - 8) }
    } catch (e) {}
    var y = a.bottom + 6
    if (y + f.height > unten) y = a.top - f.height - 6
    if (y < oben) y = Math.max(oben, unten - f.height)
    y = Math.max(8, Math.min(y, window.innerHeight - f.height - 8))
    fenster.style.left = Math.max(8, x) + 'px'
    fenster.style.top = y + 'px'
    fenster.querySelector('[data-zu]').addEventListener('click', zu)
    setTimeout(function () {
      document.addEventListener('pointerdown', aussen, true)
      document.addEventListener('keydown', taste, true)
      document.addEventListener('scroll', rollen, true)
    }, 0)
  }

  /* Kleines Fenster mit eigenem Inhalt (für die Aufteilung einer Buchung).
     beimVerlassen wird bei einem Klick daneben aufgerufen. */
  function oeffnen (anker, html, beimVerlassen) {
    zu()
    bleibt = true
    fenster = document.createElement('div')
    fenster.className = 'lb-fenster'
    fenster.setAttribute('role', 'dialog')
    fenster.innerHTML = html
    document.body.appendChild(fenster)
    abschluss = beimVerlassen || null
    platzieren(anker)
    return fenster
  }

  /* o: { titel, zeilen, monat,
          ids:       Kennungen der Immobilien (bzw. „administrativ"), die einfließen,
          manuell:   function (id) → lq.manuell,
          name:      function (id) → Bezeichnung (nur Gesamttabelle),
          label:     function (zeile) → Beschriftung,
          aufteilen: function (buchungsId) – öffnet die Aufteilung im Bereich Bankkonto,
          speichern: function (werte) → Promise; ohne sie ist nichts änderbar } */
  function zeigen (anker, o) {
    zu()
    bleibt = false
    var zeilen = [], hand = [], summe = 0
    o.ids.forEach(function (id) {
      var adm = String(id) === 'administrativ', man = o.manuell(id) || {}, bl = []
      o.zeilen.forEach(function (z) { blaetter(z, adm).forEach(function (x) { if (bl.indexOf(x) === -1) bl.push(x) }) })
      bl.forEach(function (z) {
        var m = man[z + '|' + o.monat]
        if (m) { hand.push({ id: id, z: z, w: Number(m.v) || 0, f: m.f }); summe += Number(m.v) || 0 }
      })
      buchungen.forEach(function (b) {
        if (!zugeordnet(b) || b.monat !== o.monat || String(b.immobilie_id) !== String(id)) return
        var w = null, ersetzt = null
        bl.forEach(function (z) {
          var x = anteil(b, z)
          if (x === null) return
          if (man[z.replace(/_\w+$/, '') + '|' + o.monat]) ersetzt = (ersetzt || 0) + x
          else w = (w || 0) + x
        })
        if (w !== null) { zeilen.push({ b: b, w: rund(w) }); summe += w }
        else if (ersetzt !== null) zeilen.push({ b: b, w: rund(ersetzt), aus: true })
      })
    })
    zeilen.sort(function (x, y) { return x.b.datum < y.b.datum ? -1 : 1 })
    var wo = function (id) { return o.name ? ' · ' + esc(o.name(id)) : '' }

    var html = '<div class="lb-kopf"><b>' + esc(o.titel) + '</b><button type="button" data-zu aria-label="Schließen">✕</button></div>'
    html += hand.map(function (h) {
      return '<div class="lb-z"><div><span class="lb-wer">' + esc(o.label(h.z)) + '</span><span class="lb-sub">Von Hand eingetragen' + wo(h.id) + '</span></div>' +
        '<div class="lb-b"><span class="' + klasse(h.w) + '">' + zahl(h.w) + ' €</span></div></div>'
    }).join('')
    html += zeilen.map(function (x) {
      var b = x.b, d = b.datum
      return '<div class="lb-z' + (x.aus ? ' lb-aus' : '') + '"><div><span class="lb-wer">' + esc(b.gegenpartei || b.zweck || 'Buchung') + '</span>' +
        '<span class="lb-sub">' + d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4) + wo(b.immobilie_id) + (x.aus ? ' · überschrieben' : '') + '</span>' +
        (b.gegenpartei && b.zweck ? '<span class="lb-sub">' + esc(b.zweck) + '</span>' : '') +
        (o.aufteilen && /^(miete|(hausgeld|bankrate)\d?)$/.test(b.kategorie) ? '<button type="button" class="lb-link" data-auf="' + esc(b.id) + '">Aufteilung ändern</button>' : '') + '</div>' +
        '<div class="lb-b"><span class="' + klasse(x.w) + '">' + zahl(x.w) + ' €</span>' +
        (Math.abs(x.w - b.betrag) > 0.004 ? '<span class="lb-sub">von ' + zahl(b.betrag) + ' €</span>' : '') + '</div></div>'
    }).join('')
    if (!zeilen.length && !hand.length) html += '<div class="lb-z lb-sub">Keine Buchung in diesem Monat.</div>'
    if (zeilen.filter(function (x) { return !x.aus }).length + hand.length > 1) {
      html += '<div class="lb-z lb-summe"><span>Summe</span><span class="' + klasse(summe) + '">' + zahl(summe) + ' €</span></div>'
    }

    // Eingabe: ein Feld je Zelle, bei Summenzeilen (Miete, Darlehen …) je Teilzeile
    var felder = []
    if (o.speichern && o.zeilen.length === 1 && ['cf', 'guthaben'].indexOf(o.zeilen[0]) === -1 && !/_\w/.test(o.zeilen[0].slice(1))) {
      felder = blaetter(o.zeilen[0], String(o.ids[0]) === 'administrativ')
      var man = o.manuell(o.ids[0]) || {}
      html += '<div class="lb-ein">' + felder.map(function (z) {
        var m = man[z + '|' + o.monat]
        // Im leeren Feld steht blass, was gebucht ist
        var geb = zeilen.reduce(function (s, x) { return s + (anteil(x.b, z) || 0) }, 0)
        return '<label><span>' + (felder.length > 1 ? esc(o.label(z)) : 'Von Hand eintragen') + '</span><input type="text" data-z="' + z + '" value="' +
          esc(m ? (m.f || zahl(m.v)) : '') + '" placeholder="' + zahl(geb) + '" autocomplete="off" title="Rechnen mit „=“, z. B. =320+45,50' +
          (istAusgabe(z) ? ' · Ausgaben ohne Minus eingeben, Erstattungen mit +' : '') + '" /></label>'
      }).join('') + '<div class="lb-fuss"><span class="lb-fehler"></span><button type="button" class="lb-ok" data-ok>Speichern</button></div></div>'
      if (hand.length && zeilen.length) html = html.replace('<span class="lb-fehler">', '<button type="button" class="lb-link" data-weg>Zurück zur Buchung</button><span class="lb-fehler">')
    }

    fenster = document.createElement('div')
    fenster.className = 'lb-fenster'
    fenster.setAttribute('role', 'dialog')
    fenster.innerHTML = html
    document.body.appendChild(fenster)

    if (felder.length) {
      var f0 = fenster, eingaben = [].slice.call(f0.querySelectorAll('input'))
      var vorher = eingaben.map(function (e) { return e.value })
      var laeuft = false
      var sichern = async function (werte) {
        if (laeuft) return
        laeuft = true
        try { await o.speichern(werte); if (fenster === f0) zu() }
        catch (e) { laeuft = false; if (fenster === f0) f0.querySelector('.lb-fehler').textContent = e.message || 'Nicht gespeichert.' }
      }
      abschluss = function (still) {
        var werte = {}, n = 0, falsch = null
        eingaben.forEach(function (e, i) {
          if (e.value.trim() === vorher[i].trim()) return
          var w = lesen(e.value, e.dataset.z)
          if (w === undefined) { falsch = falsch || e; return }
          werte[e.dataset.z] = w; n++
        })
        if (falsch) {
          if (still) return zu()
          f0.querySelector('.lb-fehler').textContent = 'Bitte eine Zahl oder =Formel eingeben.'
          return falsch.focus()
        }
        if (!n) return zu()
        sichern(werte)
      }
      f0.querySelector('[data-ok]').addEventListener('click', function () { abschluss(false) })
      var weg = f0.querySelector('[data-weg]')
      if (weg) weg.addEventListener('click', function () { var w = {}; felder.forEach(function (z) { w[z] = null }); sichern(w) })
      eingaben.forEach(function (e) { e.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); abschluss(false) } }) })
    }

    platzieren(anker)
    fenster.querySelectorAll('[data-auf]').forEach(function (k) { k.addEventListener('click', function () { zu(); o.aufteilen(k.dataset.auf) }) })
    // Leere Zelle mit Maus: gleich lostippen
    if (felder.length && !zeilen.length && window.matchMedia('(hover: hover)').matches) {
      var erstes = fenster.querySelector('input'); erstes.focus({ preventScroll: true }); erstes.select()
    }
  }

  var css = document.createElement('style')
  css.textContent =
    '.lb-fenster{position:fixed;z-index:950;width:340px;max-width:calc(100vw - 16px);max-height:min(420px,calc(100vh - 16px));overflow-y:auto;' +
      'background:#202024;border:1px solid rgba(255,255,255,0.16);border-radius:12px;box-shadow:0 18px 44px rgba(0,0,0,0.55);' +
      'font:400 0.82rem/1.4 Inter,sans-serif;color:#f1eee7}' +
    '.lb-kopf{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 8px 11px 14px;position:sticky;top:0;background:#202024}' +
    '.lb-kopf button{background:none;border:0;color:#9b968c;cursor:pointer;font-size:0.8rem;padding:4px 8px}.lb-kopf button:hover{color:#f1eee7}' +
    '.lb-z{display:flex;justify-content:space-between;gap:14px;padding:9px 14px;border-top:1px solid rgba(255,255,255,0.08)}' +
    '.lb-z>div{min-width:0}.lb-wer,.lb-sub{display:block;overflow-wrap:anywhere}.lb-sub{font-size:0.74rem;color:#9b968c}' +
    '.lb-b{text-align:right;white-space:nowrap}.lb-fenster .neg{color:#ef6b6b}.lb-fenster .pos{color:#5cc98a}.lb-summe{font-weight:600}' +
    '.lb-aus{opacity:0.45}.lb-aus .lb-b>span:first-child{text-decoration:line-through}' +
    '.lb-ein{padding:11px 14px 13px;border-top:1px solid rgba(255,255,255,0.08);display:flex;flex-direction:column;gap:9px}' +
    '.lb-ein label{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:0.75rem;color:#9b968c}' +
    '.lb-ein label span{min-width:0;overflow-wrap:anywhere}.lb-ein input{flex:none;width:110px;box-sizing:border-box;background:#0f0f11;border:1px solid rgba(255,255,255,0.175);border-radius:7px;color:#f1eee7;' +
      'font:400 16px/1.2 Inter,sans-serif;text-align:right;padding:7px 9px}@media(hover:hover){.lb-ein input{font-size:0.82rem}}' +
    '.lb-ein input:focus{outline:none;border-color:#d3ac5f}' +
    '.lb-fuss{display:flex;align-items:center;justify-content:flex-end;gap:12px}.lb-fehler{margin-right:auto;color:#ef6b6b;font-size:0.74rem}.lb-fehler.ok{color:#5cc98a}.lb-fehler.leer{color:#9b968c}' +
    '.lb-ok:disabled{opacity:0.4;cursor:default}' +
    '.lb-ok{background:#d3ac5f;color:#17130a;border:0;border-radius:8px;padding:8px 14px;font:600 0.8rem/1 Inter,sans-serif;cursor:pointer}' +
    '.lb-link{background:none;border:0;color:#9b968c;font:400 0.76rem/1 Inter,sans-serif;text-decoration:underline;text-underline-offset:2px;cursor:pointer;padding:0}' +
    '.lb-link:hover{color:#f1eee7}.lb-z .lb-link{margin-top:6px}' +
    'button.liq-cell.lb-hand{text-decoration:underline dotted rgba(241,238,231,0.55);text-underline-offset:4px}'
  document.head.appendChild(css)

  window.IELiqBuchungen = {
    laden: laden, setzen: function (l) { buchungen = l; geladen = true }, bereit: function () { return geladen },
    aufbauen: aufbauen, aufbauenAdm: aufbauenAdm, eintragen: eintragen, blaetter: blaetter, zeigen: zeigen, zu: zu,
    sichtbar: sichtbar, gebuchteMonate: gebuchteMonate, anteil: anteil, zugeordnet: zugeordnet, aufgeteilt: aufgeteilt, oeffnen: oeffnen,
  }
})()
