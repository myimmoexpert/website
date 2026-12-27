/* =====================================================================
   bankkonto.js – Bankkonto und Buchungen in der Liquiditätsplanung

   Holt die Buchungen über die Serverfunktion „bank-connect" (Enable Banking),
   zeigt sie als Liste und schreibt zugeordnete Buchungen in die
   Liquiditätsplanung der gewählten Immobilie. Immobilie und Kategorie wählt
   immer der Nutzer – es wird nichts vorgeschlagen und nichts automatisch
   zugeordnet.

   Grundsatz: Eine Zelle der Tabellen ist die Summe aller Buchungen mit dieser
   Immobilie, Kategorie und diesem Monat oder ein von Hand gesetzter Wert; bei jeder Änderung wird die Tabelle daraus neu aufgebaut. Werte aus
   der Zeit davor liegen in liquiditaet.archiv.

   Nutzt aus portfolio-uebersicht.html: sb, properties, overview,
   ADM_ZEILEN, admMonate, currentUserId, DMAX, HMAX,
   dK, esc, formatEurCent und die render…-Funktionen.
   ===================================================================== */
(function () {
  'use strict'

  var FN = 'bank-connect'
  var SEITE = 5                    // anfangs sichtbare Buchungen
  var NACHLADEN = 40               // je Schritt beim Scrollen
  // Zahlungen ohne Bezug zu einer Immobilie: Tabelle „Administrativ"
  var ADM = { id: 'administrativ', bezeichnung: 'Administrativ', adm: true }
  var RUND = function (n) { return Math.round(n * 100) / 100 }

  var konten = [], buchungen = [], frei = null
  // Zwei Listen: „offen" (nicht zugeordnet, aufklappbar) und „alle" (zugeordnet).
  // Jede Buchung steht in genau einer; „Nicht zuordnen" gilt als erledigt.
  var sichtbar = { offen: SEITE, alle: SEITE }
  var offeneId = null, offeneListe = 'alle'   // Buchung mit aufgeklappten Details
  var offenAuf = false
  var filter = { immobilie_id: '', kategorie: '' }   // nur für „Zugeordnete Buchungen"
  try { offenAuf = localStorage.getItem('ie_bank_offen') === '1' } catch (e) {}
  var entwurf = {}                 // id → { immobilie_id, kategorie, monat, aufteilung }
  var gestartet = false, laeuft = false, bankListe = null
  var warteschlange = Promise.resolve()
  var el = function (id) { return document.getElementById(id) }

  // ── Kategorien ────────────────────────────────────────────────
  function kategorien (propId) {
    if (propId === ADM.id) return ADM_ZEILEN.map(function (z) { return [z.key, z.label] })
    var l = [
      ['einzahlungEk', 'Einzahlung Eigenkapital'], ['einzahlungFk', 'Valutierung Fremdkapital'],
      ['kaufpreis', 'Zahlung Kaufpreis'], ['ausgabe', 'Zahlung Nebenkosten'],
      ['miete', 'Miete'], ['weitereMiete', 'Weitere Mieteinnahmen'], ['hausgeld', 'Hausgeld'],
    ]
    // Weitere Hausgelder nur, wenn sie in der Immobilie angelegt sind
    var p = immobilie(propId)
    var hg = p ? window.IECalc.hausgeldAnzahl(p) : 1
    for (var h = 2; h <= hg; h++) l.push([dK('hausgeld', h), 'Hausgeld ' + h])
    for (var n = 1; n <= DMAX; n++) l.push([dK('bankrate', n), n === 1 ? 'Darlehen' : 'Darlehen ' + n])
    return l.concat([['grundsteuer', 'Grundsteuer'], ['weitereAusgaben', 'Weitere Ausgaben'],
      ['nebenkostenabrechnung', 'Nebenkostenabrechnung']])
  }
  function nr (kat, basis) { return Number(kat.slice(basis.length)) || 1 }
  function istDarlehen (kat) { return /^bankrate\d?$/.test(kat || '') }
  function istHausgeld (kat) { return /^hausgeld\d?$/.test(kat || '') }

  // Woraus sich ein Betrag zusammensetzt. „zelle" = Zeile der Tabelle;
  // beim Hausgeld bleibt es eine Zeile, die Teile stehen nur darunter.
  function teile (kat) {
    if (kat === 'miete') {
      return [{ k: 'nkm', l: 'Nettokaltmiete', zelle: 'nkm' },
              { k: 'nk', l: 'Nebenkostenvorauszahlung', kurz: 'Nebenkosten', zelle: 'nk' }]
    }
    if (istDarlehen(kat)) {
      var n = nr(kat, 'bankrate')
      return [{ k: 'tilgung', l: 'Tilgung', zelle: dK('tilgung', n) }, { k: 'zins', l: 'Zinsen', zelle: dK('zins', n) }]
    }
    if (istHausgeld(kat)) {
      return [{ k: 'umlegbar', l: 'Umlegbar' }, { k: 'nicht', l: 'Nicht umlegbar' },
              { k: 'ruecklage', l: 'Erhaltungsrücklage', kurz: 'Rücklage' }]
    }
    return null
  }
  // Reihenfolge der Felder: beim Darlehen zuerst die Zinsen
  function teileAnzeige (kat) { var t = teile(kat); return t && istDarlehen(kat) ? t.slice().reverse() : t }
  // Miete und Darlehen brauchen die Aufteilung, sonst fehlt der Tabelle die Zeile
  function aufteilungNoetig (kat) { return kat === 'miete' || istDarlehen(kat) }

  function immobilie (id) { return id === ADM.id ? ADM : id ? properties.find(function (p) { return String(p.id) === String(id) }) : null }
  function zugeordnet (b) { return !b.ignoriert && !!(b.kategorie && b.monat && immobilie(b.immobilie_id)) }
  function offen (b) { return !b.ignoriert && !zugeordnet(b) }
  function monatName (m) { return window.IECharts ? window.IECharts.monatName(m, true) : m }
  function datumText (d) { return d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(0, 4) }

  // ── Tabelle einer Immobilie ───────────────────────────────────
  function planung (p) {
    var lq = p.liquiditaet || {}
    window.IECalc.umstellen(lq)
    return lq
  }
  function planungsMonate (p) {
    if (p.adm) return admMonate()
    var C = window.IECalc, z = C.planZeitraum(p), out = []
    for (var i = 0; i < z.count; i++) out.push(C.monatPlus(z.start, i))
    return out
  }

  // ── Buchungen → Tabellen (Aufbau in liq-buchungen.js) ─────────
  // Vergleich ohne Rücksicht auf die Reihenfolge und auf leere Zeilen
  function abdruck (o, felder) {
    var f = function (x) {
      if (!x || typeof x !== 'object') return x
      var r = {}
      Object.keys(x).sort().forEach(function (k) { var v = f(x[k]); if (v !== undefined && !(v && typeof v === 'object' && !Object.keys(v).length)) r[k] = v })
      return r
    }
    return JSON.stringify(felder.map(function (k) { return f(o && o[k]) || {} }))
  }
  var LQ_FELDER = ['cells', 'bankBuchungen', 'hausgeldTeile', 'importedCells', 'darlehen']

  // Tabellen der genannten Immobilien neu aufbauen und speichern
  async function planungSchreiben (ids, admVorher) {
    for (var i = 0; i < ids.length; i++) {
      var p = immobilie(ids[i])
      if (!p) continue
      if (p.adm) {
        var a = JSON.parse(JSON.stringify(overview.administrativ || {}))
        window.IECalc.umstellenAdm(a)
        if (admVorher) admVorher(a)
        window.IELiqBuchungen.aufbauenAdm(a)
        var u = await sb.from('portfolio_overview').upsert({ user_id: currentUserId, administrativ: a }, { onConflict: 'user_id' })
        if (u.error) throw u.error
        overview.administrativ = a
        continue
      }
      // Frisch laden: Kommentare können in der Tabelle geändert worden sein
      var r = await sb.from('portfolio').select('liquiditaet').eq('id', p.id).maybeSingle()
      if (r.error) throw r.error
      if (r.data) p.liquiditaet = r.data.liquiditaet || p.liquiditaet
      var lq = planung(p)
      window.IELiqBuchungen.aufbauen(p, lq)
      p.liquiditaet = lq
      var s = await sb.from('portfolio').update({ liquiditaet: lq }).eq('id', p.id)
      if (s.error) throw s.error
    }
    if (!ids.length) return
    renderUebersicht(); renderLiquiditaet(); renderAdministrativ(); renderBuchungsstatus(); liqPropsKopfzeilen()
    bnPunktSetzen(window.IEBenachrichtigungen ? window.IEBenachrichtigungen.sammeln(properties).length : 0)
    // Offene Tabellen der Immobilien holen sich die neuen Werte
    document.querySelectorAll('#liqProps .lp-prop').forEach(function (d) {
      var f = ids.indexOf(String(d.dataset.id)) !== -1 && d.querySelector('iframe')
      if (f) f.src = f.src
    })
  }

  var FELDER = ['immobilie_id', 'kategorie', 'monat', 'aufteilung', 'ignoriert']
  function nur (b) { var o = {}; FELDER.forEach(function (f) { o[f] = b[f] === undefined ? null : b[f] }); o.ignoriert = !!b.ignoriert; return o }

  // Zuordnungen speichern: [{ b, neu }] – erst die Buchung, dann die Planung.
  // Läuft nacheinander, damit sich schnelle Klicks nicht überholen.
  function speichern (liste) {
    var alt = liste.map(function (x) { return nur(x.b) })
    liste.forEach(function (x) { Object.assign(x.b, x.neu); delete entwurf[x.b.id] })
    zeichnen()
    warteschlange = warteschlange.then(async function () {
      anzeige('Speichern …', 'saving')
      try {
        for (var i = 0; i < liste.length; i += 8) {
          var erg = await Promise.all(liste.slice(i, i + 8).map(function (x) {
            return sb.from('bank_buchungen').update(nur(x.b)).eq('id', x.b.id)
          }))
          var f = erg.find(function (r) { return r.error })
          if (f) throw f.error
        }
        var betroffen = {}
        liste.forEach(function (x, j) {
          [alt[j], x.b].forEach(function (z) {
            if (!z.ignoriert && z.immobilie_id && z.kategorie && z.monat) betroffen[z.immobilie_id] = true
          })
        })
        await planungSchreiben(Object.keys(betroffen))
        anzeige('✓ Gespeichert', 'saved', 2500)
      } catch (e) {
        console.error('Zuordnung speichern:', e)
        // Zurück auf den alten Stand, auch in der Datenbank
        liste.forEach(function (x, j) { Object.assign(x.b, alt[j]) })
        await Promise.all(liste.map(function (x) { return sb.from('bank_buchungen').update(nur(x.b)).eq('id', x.b.id) })).catch(function () {})
        anzeige('')
        status('Die Zuordnung konnte nicht gespeichert werden. Bitte erneut versuchen.', 'err')
      }
      zeichnen()
    })
    return warteschlange
  }

  function anzeige (text, art, weg) {
    var i = el('siImport')
    if (!i) return
    i.textContent = text; i.className = 'save-indicator' + (art ? ' ' + art : '')
    if (weg) setTimeout(function () { if (i.textContent === text) i.textContent = '' }, weg)
  }
  function status (text, art) {
    var s = el('bkStatus')
    if (s) { s.textContent = text || ''; s.className = 'bk-status' + (art ? ' ' + art : '') }
  }

  // ── Monat und Aufteilung vorbelegen ───────────────────────────
  // Anhaltspunkt für die Aufteilung: importierter Tilgungsplan, sonst die früher
  // in der Tabelle erfassten Werte dieses Monats
  function plan (p, zeile, m) {
    var lq = p.liquiditaet || {}, a = lq.archiv || {}, tp = (lq.tilgungsplan || {})[zeile] || {}
    var w = tp[m] !== undefined ? tp[m] : (a.planWerte || {})[zeile + '|' + m]
    if (w === undefined) w = ((a.cells || {})[zeile] || {})[m]
    return RUND(Number(w) || 0)
  }
  function schonGebucht (propId, kat, m, ausser) {
    return buchungen.some(function (x) {
      return x !== ausser && zugeordnet(x) && String(x.immobilie_id) === String(propId) && x.kategorie === kat && x.monat === m
    })
  }
  // Monat: der des Buchungsdatums. Kommt gegen Monatsende eine zweite Zahlung
  // derselben Art, ist es die für den Folgemonat (Miete vor dem Ersten).
  function monatFuer (b, propId, kat) {
    var m = b.datum.slice(0, 7)
    var laufend = kat === 'miete' || kat === 'weitereMiete' || istHausgeld(kat) || istDarlehen(kat)
    return laufend && Number(b.datum.slice(8, 10)) >= 20 && schonGebucht(propId, kat, m, b)
      ? window.IECalc.monatPlus(m, 1) : m
  }

  // Aufteilung vorbelegen: wie bei der letzten gleich hohen Buchung, sonst aus
  // Tilgungsplan bzw. früheren Werten. Passen sie nicht zum Betrag → „pruefen".
  function aufteilungFuer (b, propId, kat, m) {
    var t = teile(kat), p = immobilie(propId), abs = Math.abs(b.betrag)
    if (!t || !p) return null
    if (!istDarlehen(kat)) {
      var gleich = buchungen.filter(function (x) {
        return x !== b && zugeordnet(x) && String(x.immobilie_id) === String(propId) && x.kategorie === kat &&
          x.aufteilung && !x.aufteilung.pruefen && Math.abs(Math.abs(x.betrag) - abs) < 0.005
      }).sort(function (x, y) { return x.datum < y.datum ? 1 : -1 })[0]
      if (gleich) return Object.assign({}, gleich.aufteilung)
    }
    if (!t[0].zelle) return null
    // Was laut Plan nach anderen Buchungen desselben Monats noch offen ist
    var rest = t.map(function (x) {
      var schon = 0
      buchungen.forEach(function (y) {
        if (y !== b && zugeordnet(y) && String(y.immobilie_id) === String(propId) && y.kategorie === kat && y.monat === m) {
          schon += Number((y.aufteilung || {})[x.k]) || 0
        }
      })
      return Math.max(0, RUND(Math.abs(plan(p, x.zelle, m)) - schon))
    })
    var summe = RUND(rest[0] + rest[1])
    if (!summe) return null
    var a = {}, zweiter = Math.min(rest[1], abs)
    a[t[1].k] = RUND(zweiter)
    a[t[0].k] = RUND(abs - zweiter)
    if (Math.abs(summe - abs) > 0.005) a.pruefen = true
    return a
  }

  // Vollständige Zuordnung aus Immobilie und Kategorie; null, wenn etwas fehlt
  function fertig (b, propId, kat, monat, aufteilung) {
    var p = immobilie(propId)
    if (!p || !kat) return null
    var m = monat || monatFuer(b, propId, kat)
    var a = aufteilung || aufteilungFuer(b, propId, kat, m)
    if (!a && aufteilungNoetig(kat)) return { fehlt: 'Bitte den Betrag aufteilen.', monat: m }
    return { neu: { immobilie_id: String(propId), kategorie: kat, monat: m, aufteilung: a, ignoriert: false } }
  }

  // ── Liste zeichnen ────────────────────────────────────────────
  function stand (b) {
    if (b.ignoriert) return { art: 'aus' }
    if (zugeordnet(b)) return { art: 'ok', immobilie_id: b.immobilie_id, kategorie: b.kategorie }
    var e = entwurf[b.id]
    if (e) return { art: 'offen', immobilie_id: e.immobilie_id, kategorie: e.kategorie }
    // Erst eine von beiden Angaben gemacht (oder die Immobilie gibt es nicht mehr)
    if (b.immobilie_id || b.kategorie) return { art: 'offen', immobilie_id: immobilie(b.immobilie_id) ? b.immobilie_id : null, kategorie: b.kategorie }
    return { art: 'offen' }
  }

  function unterzeile (b, s) {
    if (s.art === 'offen' && s.immobilie_id && s.kategorie) {
      return '<button type="button" class="bk-split offen" data-tun="details"><b>' + (teile(s.kategorie) ? 'Aufteilen' : 'Angaben ergänzen') + '</b></button>'
    }
    if (!zugeordnet(b)) return ''
    var monat = b.monat !== b.datum.slice(0, 7) ? '<button type="button" class="bk-teil" data-tun="details">für ' + esc(monatName(b.monat)) + '</button>' : ''
    var t = teileAnzeige(b.kategorie), a = b.aufteilung
    if (!t) return monat
    var text = a ? t.filter(function (x) { return Number(a[x.k]) }).map(function (x) {
      return '<span>' + esc(x.kurz || x.l) + ' <i>' + zahl(a[x.k]) + '</i></span>'
    }).join('') : ''
    return monat + '<button type="button" class="bk-split' + (!a || a.pruefen ? ' offen' : '') + '" data-tun="details" title="Aufteilung ändern">' + text +
      '<b>' + (!a ? 'Aufteilen' : a.pruefen ? 'Bitte prüfen' : 'Ändern') + '</b></button>'
  }
  function zahl (n) { return Number(n || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
  function option (w, l, an) { return '<option value="' + esc(w) + '"' + (an ? ' selected' : '') + '>' + esc(l) + '</option>' }

  function zeileHtml (b, liste) {
    var s = stand(b), aus = s.art === 'aus'
    var immo = option('', '– Immobilie –', !aus && !s.immobilie_id) + option('__aus', 'Nicht zuordnen', aus) +
      properties.concat([ADM]).map(function (p) { return option(p.id, p.bezeichnung || 'Immobilie', String(p.id) === String(s.immobilie_id)) }).join('')
    var kat = option('', '– Kategorie –', !s.kategorie) +
      kategorien(s.immobilie_id).map(function (k) { return option(k[0], k[1], k[0] === s.kategorie) }).join('')
    var auf = offeneId === b.id && offeneListe === liste
    var wer = b.gegenpartei || b.zweck || 'Buchung', zweck = b.gegenpartei ? b.zweck : ''
    return '<tr data-id="' + b.id + '" class="bk-z bk-' + s.art + (aus ? ' bk-skip' : '') + (auf ? ' bk-auf' : '') + '">' +
      '<td class="bk-date">' + datumText(b.datum) + '</td>' +
      '<td class="bk-text" title="' + esc(b.zweck || '') + '"><span class="bk-wer">' + esc(wer) + '</span>' +
        (zweck ? '<span class="bk-zweck">' + esc(zweck) + '</span>' : '') + '</td>' +
      '<td class="bk-amount ' + (b.betrag < 0 ? 'neg' : 'pos') + '">' + formatEurCent(b.betrag) + '</td>' +
      '<td class="bk-immo"><select class="bk-sel" data-feld="immobilie_id" aria-label="Immobilie">' + immo + '</select></td>' +
      '<td class="bk-kat"><select class="bk-sel" data-feld="kategorie" aria-label="Kategorie"' + (aus ? ' disabled' : '') + '>' + kat + '</select>' +
        unterzeile(b, s) + '</td>' +
      '<td class="bk-akt">' +
        (s.art === 'ok' ? '<span class="bk-haken" title="Zugeordnet">✓</span>' : '<span class="bk-haken"></span>') +
        '<button type="button" class="bk-mehr" data-tun="details" title="Details" aria-label="Details" aria-expanded="' + auf + '">▾</button>' +
      '</td></tr>' + (auf ? detailHtml(b, s) : '')
  }

  function detailHtml (b, s) {
    var e = entwurf[b.id] || {}, p = immobilie(s.immobilie_id), kat = s.kategorie
    var m = e.monat || b.monat || (p && kat ? monatFuer(b, p.id, kat) : b.datum.slice(0, 7))
    var a = e.aufteilung || (zugeordnet(b) ? b.aufteilung : null) || (p && kat ? aufteilungFuer(b, p.id, kat, m) : null) || {}
    var t = p && kat ? teileAnzeige(kat) : null, h = ''
    if (b.zweck && !t) h += '<p class="bk-voll">' + esc(b.zweck) + '</p>'
    if (p && kat) {
      var monate = planungsMonate(p)
      if (monate.indexOf(m) === -1) monate = [m].concat(monate)
      // Alles in einer Zeile: Teilbeträge, Monat, Speichern
      h += '<div class="bk-auft">' + (t ? '<div class="bk-auft-t">' + (kat === 'miete' ? 'Miete' : istDarlehen(kat) ? 'Darlehensrate' : 'Hausgeld') +
        ' von ' + zahl(Math.abs(b.betrag)) + ' € aufteilen</div>' : '') + '<div class="bk-felder">' +
        (t || []).map(function (x) {
          return '<label>' + esc(x.l) + '<input class="bk-sel bk-betrag" data-det="' + x.k + '" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' +
            (a[x.k] === undefined ? '' : zahl(a[x.k])) + '" /></label>'
        }).join('') +
        '<label>Gilt für Monat<select class="bk-sel" data-det="monat">' +
        monate.map(function (x) { return option(x, monatName(x), x === m) }).join('') + '</select></label>' +
        '<button type="button" class="bk-btn-primary" data-tun="speichern">Speichern</button></div>' +
        '<div class="bk-fuss">' + (t ? '<span class="bk-rest" data-rest></span>' : '') + '<span class="bk-note" data-hinweis></span>' +
        (zugeordnet(b) ? '<button type="button" class="bk-teil" data-tun="aufheben">Zuordnung aufheben</button>' : '') + '</div></div>'
    } else if (!b.ignoriert && !b.zweck) h += '<p class="bk-voll">Bitte Immobilie und Kategorie wählen.</p>'
    return '<tr class="bk-det" data-fuer="' + b.id + '" data-kontext="' + esc([b.id, s.immobilie_id, kat].join('|')) + '"><td colspan="6">' + h + '</td></tr>'
  }

  function tabelle (liste, name) {
    var mehr = sichtbar[name] > SEITE && liste.length > SEITE
    return '<div class="bk-table-wrap' + (mehr ? ' bk-rolle' : '') + '"><table class="bk-table bk-buch"><thead><tr><th>Datum</th><th>Buchung</th><th class="ta-r">Betrag</th>' +
      '<th>Immobilie</th><th>Kategorie</th><th></th></tr></thead><tbody>' +
      liste.slice(0, sichtbar[name]).map(function (b) { return zeileHtml(b, name) }).join('') + '</tbody></table></div>' +
      (liste.length > SEITE ? '<button type="button" class="bk-btn bk-weitere" data-weitere>' +
        (mehr ? 'Weniger anzeigen' : 'Weitere anzeigen (' + (liste.length - SEITE) + ')') + '</button>' : '')
  }

  // Filter über „Zugeordnete Buchungen": Immobilie und/oder Kategorie
  function gefiltert () {
    return buchungen.filter(function (b) {
      if (offen(b)) return false
      if (filter.immobilie_id === '__aus') return b.ignoriert
      return (!filter.immobilie_id || String(b.immobilie_id) === filter.immobilie_id) && (!filter.kategorie || b.kategorie === filter.kategorie)
    })
  }
  // Ohne gewählte Immobilie: alle Kategorien, auch die nur in „Administrativ" vorkommen
  function filterKategorien () {
    if (filter.immobilie_id === '__aus') return []
    if (filter.immobilie_id) return kategorien(filter.immobilie_id)
    // Weitere Hausgelder anbieten, sobald eine Immobilie sie hat
    var meiste = properties.slice().sort(function (a, b) { return window.IECalc.hausgeldAnzahl(b) - window.IECalc.hausgeldAnzahl(a) })[0]
    var l = kategorien(meiste && meiste.id)
    return l.concat(kategorien(ADM.id).filter(function (k) { return !l.some(function (x) { return x[0] === k[0] }) })
      .map(function (k) { return [k[0], k[1] + ' (Administrativ)'] }))
  }
  function filterHtml (n, gesamt) {
    var aktiv = filter.immobilie_id || filter.kategorie
    return '<div class="bk-filter"><select class="bk-sel" data-filter="immobilie_id" aria-label="Nach Immobilie filtern">' +
      option('', 'Alle Immobilien', !filter.immobilie_id) +
      properties.concat([ADM]).map(function (p) { return option(p.id, p.bezeichnung || 'Immobilie', String(p.id) === filter.immobilie_id) }).join('') +
      option('__aus', 'Nicht zuordnen', filter.immobilie_id === '__aus') + '</select>' +
      '<select class="bk-sel" data-filter="kategorie" aria-label="Nach Kategorie filtern">' + option('', 'Alle Kategorien', !filter.kategorie) +
      filterKategorien().map(function (k) { return option(k[0], k[1], k[0] === filter.kategorie) }).join('') + '</select>' +
      (aktiv ? '<span>' + n + ' von ' + gesamt + '</span><button type="button" class="bk-teil" data-filterweg>Zurücksetzen</button>' : '') + '</div>'
  }

  // Beim Scrollen ans Ende die nächsten Zeilen anhängen
  function nachladen (w) {
    var name = w.closest('[data-liste]').dataset.liste
    var liste = name === 'offen' ? buchungen.filter(offen) : gefiltert()
    if (sichtbar[name] >= liste.length || w.scrollTop + w.clientHeight < w.scrollHeight - 200) return
    w.querySelector('tbody').insertAdjacentHTML('beforeend',
      liste.slice(sichtbar[name], sichtbar[name] + NACHLADEN).map(function (b) { return zeileHtml(b, name) }).join(''))
    sichtbar[name] += NACHLADEN
  }

  function zeichnen () {
    var z = el('bkListe')
    if (!z) return
    // Tastaturfokus über das Neuzeichnen retten
    var a = document.activeElement, tr = a && a.closest && a.closest('#bkListe tr[data-id]')
    var fokus = a && a.dataset && a.dataset.filter ? '[data-filter="' + a.dataset.filter + '"]' : tr && a.dataset.feld
      ? '[data-liste="' + a.closest('[data-liste]').dataset.liste + '"] tr[data-id="' + tr.dataset.id + '"] [data-feld="' + a.dataset.feld + '"]' : null

    if (!konten.length) { z.innerHTML = ''; return }
    if (!buchungen.length) { z.innerHTML = laeuft ? '' : '<div class="ov-empty">Noch keine Buchungen.</div>'; return }
    // Angefangene Eingaben in der Aufteilung behalten (gespeichert wird nebenher)
    var det = z.querySelector('tr.bk-det'), eingabe = null
    if (det) {
      eingabe = { k: det.dataset.kontext, w: {}, f: det.contains(a) && a.dataset.det }
      det.querySelectorAll('[data-det]').forEach(function (x) { eingabe.w[x.dataset.det] = x.value })
      if (eingabe.f && a.setSelectionRange) eingabe.s = [a.selectionStart, a.selectionEnd]
    }
    // Scrollposition der Listen behalten
    var rollen = {}
    z.querySelectorAll('.bk-rolle').forEach(function (w) { rollen[w.closest('[data-liste]').dataset.liste] = [w.scrollTop, w.scrollLeft] })
    var lOffen = buchungen.filter(offen), lAlle = gefiltert()

    z.innerHTML =
      '<details class="liq-auf lp-prop bk-offenbox" data-liste="offen"' + (offenAuf ? ' open' : '') + '><summary>' +
        '<span class="liq-auf-chev">▾</span><span class="liq-auf-titel"><span class="lp-name">Nicht zugeordnete Buchungen</span></span>' +
        '<span class="bk-zahl' + (lOffen.length ? '' : ' null') + '">' + lOffen.length + '</span></summary>' +
        '<div class="lp-frame-wrap"><div class="lp-body">' +
        (lOffen.length ? tabelle(lOffen, 'offen') : '<div class="ov-empty">Alle Buchungen sind zugeordnet.</div>') +
        '</div></div></details>' +
      '<div class="bk-kopf"><div class="bk-titel">Zugeordnete Buchungen</div>' + filterHtml(lAlle.length, buchungen.length - lOffen.length) + '</div>' +
      '<div data-liste="alle">' + (lAlle.length ? tabelle(lAlle, 'alle') : '<div class="ov-empty">' + (filter.immobilie_id || filter.kategorie ? 'Keine passenden Buchungen.' : 'Noch keine Buchung zugeordnet.') + '</div>') + '</div>'
    Object.keys(rollen).forEach(function (n) {
      var w = z.querySelector('[data-liste="' + n + '"] .bk-rolle')
      if (w) { w.scrollTop = rollen[n][0]; w.scrollLeft = rollen[n][1] }
    })
    var neuDet = z.querySelector('tr.bk-det')
    if (eingabe && neuDet && neuDet.dataset.kontext === eingabe.k) {
      neuDet.querySelectorAll('[data-det]').forEach(function (x) { if (eingabe.w[x.dataset.det] !== undefined) x.value = eingabe.w[x.dataset.det] })
      var fe = eingabe.f && neuDet.querySelector('[data-det="' + eingabe.f + '"]')
      if (fe) { fe.focus({ preventScroll: true }); if (eingabe.s && fe.setSelectionRange) fe.setSelectionRange(eingabe.s[0], eingabe.s[1]) }
    }
    z.querySelectorAll('tr.bk-det').forEach(function (tr) { restZeigen(tr, finde(tr.dataset.fuer)) })
    if (fokus) { var f = z.querySelector(fokus); if (f) f.focus({ preventScroll: true }) }
  }

  // ── Bedienung der Liste ───────────────────────────────────────
  function finde (id) { return buchungen.find(function (b) { return b.id === id }) }

  function waehlen (b, feld, wert, liste) {
    if (feld === 'immobilie_id' && wert === '__aus') {
      return speichern([{ b: b, neu: { immobilie_id: null, kategorie: null, monat: null, aufteilung: null, ignoriert: true } }])
    }
    var s = stand(b), prop = s.immobilie_id, kat = s.kategorie
    if (feld === 'immobilie_id') prop = wert || null
    else kat = wert || null
    // Gibt es dieses weitere Hausgeld in der neuen Immobilie nicht?
    if (kat && !kategorien(prop).some(function (k) { return k[0] === kat })) kat = null

    if (!prop || !kat) {
      // Auch die erste der beiden Angaben bleibt gespeichert
      speichern([{ b: b, neu: { immobilie_id: prop ? String(prop) : null, kategorie: kat, monat: null, aufteilung: null, ignoriert: false } }])
      entwurf[b.id] = { immobilie_id: prop, kategorie: kat }
      return zeichnen()
    }
    var war = zugeordnet(b), f = fertig(b, prop, kat, war && kat === b.kategorie ? b.monat : null)
    if (!teile(kat)) return speichern([{ b: b, neu: f.neu }])
    // Miete, Darlehen, Hausgeld: die Aufteilung klappt direkt unter der Buchung auf
    if (war && f.neu) {
      offeneId = b.id; offeneListe = liste
      speichern([{ b: b, neu: f.neu }])
    } else {
      speichern([{ b: b, neu: { immobilie_id: String(prop), kategorie: kat, monat: null, aufteilung: null, ignoriert: false } }])
      entwurf[b.id] = { immobilie_id: prop, kategorie: kat, monat: f.neu ? f.neu.monat : f.monat, aufteilung: f.neu ? f.neu.aufteilung : null }
      // Noch nicht gespeichert, steht also bei den nicht zugeordneten
      offeneId = b.id; offeneListe = 'offen'; offenAuf = true
      zeichnen()
    }
    zeigeOffene(war)
  }

  // Geöffnete Buchung ins Bild holen und das erste Feld anwählen
  function zeigeOffene (scrollen) {
    var tr = el('bkListe').querySelector('[data-liste="' + offeneListe + '"] tr.bk-det[data-fuer="' + offeneId + '"]')
    if (!tr) return
    if (scrollen) tr.previousElementSibling.scrollIntoView({ block: 'center' })
    else tr.scrollIntoView({ block: 'nearest' })
    var f = tr.querySelector('.bk-betrag')
    if (f && window.matchMedia('(hover: hover)').matches) { f.focus({ preventScroll: true }); f.select() }
  }

  // Von außen (Klick auf eine Zahl in den Tabellen): Buchung mit Aufteilung öffnen
  function oeffnen (id) {
    var b = finde(id)
    if (!b) return
    filter = { immobilie_id: '', kategorie: '' }
    offeneId = b.id; offeneListe = offen(b) ? 'offen' : 'alle'
    if (offen(b)) offenAuf = true
    var liste = offen(b) ? buchungen.filter(offen) : gefiltert()
    var i = liste.indexOf(b)
    if (i >= sichtbar[offeneListe]) sichtbar[offeneListe] = Math.max(NACHLADEN, i + 5)
    zeichnen()
    zeigeOffene(true)
  }

  function lesen (s) {
    s = String(s || '').replace(/[\s€]/g, '')
    if (!s) return null
    if (s.indexOf(',') !== -1) s = s.replace(/\./g, '').replace(',', '.')
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '')
    return /^\d+(\.\d+)?$/.test(s) ? RUND(Number(s)) : NaN
  }

  // Beim Eintragen ergänzt sich der letzte freie Teil von selbst
  function teilGeaendert (tr, b, k) {
    var t = teile(stand(b).kategorie), abs = Math.abs(b.betrag)
    var feld = function (x) { return tr.querySelector('[data-det="' + x + '"]') }
    var w = lesen(feld(k).value)
    if (w === null || isNaN(w)) return
    var ausgleich
    if (t.length === 2) ausgleich = t[0].k === k ? t[1].k : t[0].k
    else {
      // Hausgeld: der Rest ist die Rücklage; wird sie selbst geändert, der nicht umlegbare Teil
      ausgleich = k === 'ruecklage' ? 'nicht' : 'ruecklage'
      if (k === 'umlegbar' && lesen(feld('nicht').value) === null) return
      if (k === 'nicht' && lesen(feld('umlegbar').value) === null) return
      if (k === 'ruecklage' && lesen(feld('umlegbar').value) === null) return
    }
    var andere = t.reduce(function (s, x) { return x.k === ausgleich ? s : s + (lesen(feld(x.k).value) || 0) }, 0)
    var r = RUND(abs - andere)
    if (r >= 0) feld(ausgleich).value = zahl(r)
    hinweis(tr, '')
  }
  function restZeigen (tr, b) {
    var r = tr.querySelector('[data-rest]')
    if (!r) return
    var t = teile(stand(b).kategorie), werte = t.map(function (x) { return lesen(tr.querySelector('[data-det="' + x.k + '"]').value) })
    var leer = werte.every(function (w) { return w === null })
    var rest = RUND(Math.abs(b.betrag) - werte.reduce(function (s, w) { return s + (w || 0) }, 0))
    var falsch = werte.some(function (w) { return w !== null && isNaN(w) })
    var ok = !falsch && Math.abs(rest) < 0.005
    r.className = 'bk-rest' + (ok ? ' ok' : leer ? '' : ' err')
    r.textContent = falsch ? 'Bitte nur Zahlen eintragen, z. B. 150,00.' : ok ? '✓ Vollständig aufgeteilt'
      : leer ? (t.length > 2 ? 'Kann auch leer bleiben.' : 'Einen Betrag eintragen – der andere ergänzt sich.')
      : rest > 0 ? 'Noch ' + zahl(rest) + ' € offen' : zahl(-rest) + ' € zu viel'
  }
  function hinweis (tr, text) { var h = tr.querySelector('[data-hinweis]'); if (h) h.textContent = text }

  function detailsSpeichern (tr, b) {
    var s = stand(b), t = teile(s.kategorie), a = null
    var m = tr.querySelector('[data-det="monat"]').value
    if (t) {
      var werte = t.map(function (x) { return lesen(tr.querySelector('[data-det="' + x.k + '"]').value) })
      if (werte.some(function (w) { return isNaN(w) })) return hinweis(tr, 'Bitte nur Zahlen eintragen, z. B. 150,00.')
      var leer = werte.every(function (w) { return w === null })
      if (!leer || aufteilungNoetig(s.kategorie)) {
        var summe = RUND(werte.reduce(function (x, y) { return x + (y || 0) }, 0))
        if (Math.abs(summe - Math.abs(b.betrag)) > 0.005) {
          return hinweis(tr, 'Die Teile ergeben ' + zahl(summe) + ' €, gebucht sind ' + zahl(Math.abs(b.betrag)) + ' €.')
        }
        a = {}
        t.forEach(function (x, i) { a[x.k] = werte[i] || 0 })
      }
    }
    offeneId = null
    speichern([{ b: b, neu: { immobilie_id: String(s.immobilie_id), kategorie: s.kategorie, monat: m, aufteilung: a, ignoriert: false } }])
  }

  function listeVerdrahten () {
    var z = el('bkListe')
    var wo = function (e) { var l = e.target.closest('[data-liste]'); return l ? l.dataset.liste : 'alle' }
    z.addEventListener('scroll', function (e) { if (e.target.classList && e.target.classList.contains('bk-rolle')) nachladen(e.target) }, true)
    // „toggle" steigt nicht auf, deshalb in der Fangphase
    z.addEventListener('toggle', function (e) {
      if (!e.target.classList.contains('bk-offenbox') || offenAuf === e.target.open) return
      offenAuf = e.target.open
      try { localStorage.setItem('ie_bank_offen', offenAuf ? '1' : '0') } catch (x) {}
    }, true)
    z.addEventListener('change', function (e) {
      if (e.target.dataset.filter) {
        filter[e.target.dataset.filter] = e.target.value
        if (!filterKategorien().some(function (k) { return k[0] === filter.kategorie })) filter.kategorie = ''
        sichtbar.alle = SEITE
        if (offeneListe === 'alle') offeneId = null
        return zeichnen()
      }
      var tr = e.target.closest('tr')
      if (e.target.dataset.feld) return waehlen(finde(tr.dataset.id), e.target.dataset.feld, e.target.value, wo(e))
      if (e.target.dataset.det === 'monat') {
        // Anderer Monat → andere Planwerte: noch nicht gespeicherte Aufteilung neu vorbelegen
        var b = finde(tr.dataset.fuer), s = stand(b)
        if (zugeordnet(b) && b.aufteilung && !istDarlehen(s.kategorie)) return
        var a = aufteilungFuer(b, s.immobilie_id, s.kategorie, e.target.value)
        if (a) teile(s.kategorie).forEach(function (x) { tr.querySelector('[data-det="' + x.k + '"]').value = zahl(a[x.k]) })
        restZeigen(tr, b)
        return
      }
      if (e.target.dataset.det) {
        teilGeaendert(tr, finde(tr.dataset.fuer), e.target.dataset.det)
        restZeigen(tr, finde(tr.dataset.fuer))
      }
    })
    z.addEventListener('input', function (e) {
      if (e.target.classList.contains('bk-betrag')) { var tr = e.target.closest('tr'); restZeigen(tr, finde(tr.dataset.fuer)) }
    })
    z.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || !e.target.classList.contains('bk-betrag')) return
      var tr = e.target.closest('tr'), b = finde(tr.dataset.fuer)
      teilGeaendert(tr, b, e.target.dataset.det)
      detailsSpeichern(tr, b)
    })
    z.addEventListener('click', function (e) {
      var k = e.target.closest('button')
      if (!k) return
      if (k.dataset.filterweg !== undefined) { filter = { immobilie_id: '', kategorie: '' }; sichtbar.alle = SEITE; return zeichnen() }
      if (k.dataset.weitere !== undefined) { sichtbar[wo(e)] = sichtbar[wo(e)] > SEITE ? SEITE : NACHLADEN; return zeichnen() }
      var tr = k.closest('tr'), b = finde(tr.dataset.id || tr.dataset.fuer)
      if (k.dataset.tun === 'details') {
        var zu = offeneId === b.id && offeneListe === wo(e)
        offeneId = zu ? null : b.id; offeneListe = wo(e); zeichnen()
        if (!zu) zeigeOffene(false)
      }
      if (k.dataset.tun === 'speichern') detailsSpeichern(tr, b)
      if (k.dataset.tun === 'aufheben') {
        offeneId = null
        speichern([{ b: b, neu: { immobilie_id: null, kategorie: null, monat: null, aufteilung: null, ignoriert: false } }])
      }
    })
  }

  // ── Konten ────────────────────────────────────────────────────
  async function rufen (aktion, daten) {
    var s = (await sb.auth.getSession()).data.session
    var res
    try {
      res = await fetch(SUPABASE_URL + '/functions/v1/' + FN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: 'Bearer ' + (s ? s.access_token : '') },
        body: JSON.stringify(Object.assign({ aktion: aktion }, daten || {})),
      })
    } catch (e) { throw Object.assign(new Error('Die Bankanbindung ist nicht erreichbar.'), { code: 'netz' }) }
    var d = await res.json().catch(function () { return {} })
    if (!res.ok) throw Object.assign(new Error(d.error || 'Die Bankanbindung ist nicht erreichbar.'), { code: d.code || '' })
    return d
  }

  function kontenZeichnen () {
    var z = el('bkKonten')
    if (!z) return
    z.innerHTML = konten.map(function (k) {
      var tage = k.gueltig_bis ? Math.floor((Date.parse(k.gueltig_bis) - Date.now()) / 86400000) : 999
      var ab = k.status === 'abgelaufen' || tage < 0
      var abruf = k.letzter_abruf ? new Date(k.letzter_abruf).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null
      return '<div class="bk-konto" data-konto="' + k.id + '"><div><b>' + esc(k.bank_name) + '</b><span>' +
        esc([k.name, k.iban_ende ? '•••• ' + k.iban_ende : ''].filter(Boolean).join(' · ')) + '</span></div>' +
        '<span class="bk-konto-st' + (ab || tage <= 14 ? ' warn' : '') + '">' +
          (ab ? 'Freigabe abgelaufen' : tage <= 14 ? 'Freigabe läuft in ' + tage + (tage === 1 ? ' Tag' : ' Tagen') + ' ab' : abruf ? 'Stand ' + abruf : '') + '</span>' +
        (ab || tage <= 14 ? '<button type="button" class="bk-btn" data-k="erneuern">Freigabe erneuern</button>' : '') +
        (ab ? '' : '<button type="button" class="bk-btn" data-k="abrufen"' + (laeuft ? ' disabled' : '') + '>Aktualisieren</button>') +
        '<button type="button" class="bk-btn bk-weg" data-k="trennen" title="Bankkonto entfernen" aria-label="Bankkonto entfernen">✕</button></div>'
    }).join('')
    var neu = el('bkNeu')
    if (neu) neu.hidden = !frei
  }

  async function laden () {
    var k = await sb.from('bank_konten').select('*').order('erstellt_am', { ascending: true })
    if (k.error) throw k.error
    var alle = []
    for (var von = 0; ; von += 1000) {
      var r = await sb.from('bank_buchungen').select('*').order('datum', { ascending: false }).order('id', { ascending: true }).range(von, von + 999)
      if (r.error) throw r.error
      alle = alle.concat(r.data)
      if (r.data.length < 1000) break
    }
    konten = k.data
    buchungen = alle.map(function (b) { b.betrag = Number(b.betrag); return b })
    window.IELiqBuchungen.setzen(buchungen)
    kontenZeichnen(); zeichnen()
  }

  // Tabellen und Buchungen müssen übereinstimmen. Weicht etwas ab (Umstellung,
  // abgebrochenes Speichern), wird die Tabelle aus den Buchungen neu aufgebaut.
  async function abgleichen () {
    if (!konten.length) return
    var anders = properties.filter(function (p) {
      var alt = p.liquiditaet || {}
      var soll = { manuell: alt.manuell, archiv: alt.archiv, darlehenMin: alt.darlehenMin }
      window.IELiqBuchungen.aufbauen(p, soll)
      return !p.liquiditaet || abdruck(soll, LQ_FELDER) !== abdruck(p.liquiditaet, LQ_FELDER)
    }).map(function (p) { return String(p.id) })
    var a = { manuell: (overview.administrativ || {}).manuell }, f = ADM_ZEILEN.map(function (z) { return z.key })
    window.IELiqBuchungen.aufbauenAdm(a)
    if (abdruck(a, f) !== abdruck(overview.administrativ, f)) anders.push(ADM.id)
    if (anders.length) await planungSchreiben(anders)
  }

  async function abrufen (ids, nachFreigabe) {
    if (laeuft || !ids.length) return
    laeuft = true
    kontenZeichnen()
    status(nachFreigabe ? 'Buchungen werden geholt – das kann beim ersten Mal eine Minute dauern …' : 'Buchungen werden aktualisiert …', 'busy')
    var neu = 0, fehler = ''
    for (var i = 0; i < ids.length; i++) {
      try { neu += (await rufen('abrufen', { konto_id: ids[i], nach_freigabe: !!nachFreigabe })).neu }
      catch (e) { fehler = e.message }
    }
    laeuft = false
    try { await warteschlange; await laden() } catch (e) { fehler = 'Die Buchungen konnten nicht geladen werden.' }
    status(fehler || (neu ? (neu === 1 ? '1 neue Buchung.' : neu + ' neue Buchungen.') : 'Keine neuen Buchungen.'), fehler ? 'err' : 'ok')
  }

  async function freigeben (bank, art) {
    status('Weiter zur Bank …', 'busy')
    try { location.href = (await rufen('start', { bank: bank, kontoart: art })).url }
    catch (e) { status(e.message, 'err') }
  }

  async function trennen (k) {
    if (!confirm(k.bank_name + (k.iban_ende ? ' •••• ' + k.iban_ende : '') + ' entfernen?\n\nAlle Buchungen dieses Kontos und ihre Zuordnungen werden gelöscht. Damit verschwinden auch ihre Zahlen aus den Tabellen (von Hand eingetragene bleiben). Ältere Buchungen kann die Bank später oft nicht mehr liefern.\n\nZum Verlängern des Zugriffs reicht „Freigabe erneuern“.')) return
    status('Wird entfernt …', 'busy')
    try {
      await warteschlange
      await rufen('trennen', { konto_id: k.id })
      var ids = {}
      buchungen.forEach(function (b) { if (b.konto_id === k.id && zugeordnet(b)) ids[b.immobilie_id] = true })
      await laden()
      await planungSchreiben(Object.keys(ids))
      status('Bankkonto entfernt.', 'ok')
    } catch (e) { status(e.message || 'Das Konto konnte nicht entfernt werden.', 'err') }
  }

  // ── Bankkonto hinzufügen ──────────────────────────────────────
  var gewaehlt = null
  async function auswahlOeffnen () {
    var w = el('bkWahl')
    if (!w.hidden) { w.hidden = true; return }
    w.hidden = false; gewaehlt = null
    w.innerHTML = '<input type="text" class="bk-sel bk-suche" id="bkSuche" placeholder="Bank suchen, z. B. Sparkasse …" autocomplete="off" aria-label="Bank suchen" />' +
      '<div id="bkTreffer" class="bk-treffer"></div>'
    el('bkSuche').addEventListener('input', trefferZeichnen)
    el('bkSuche').focus()
    if (!bankListe) {
      el('bkTreffer').textContent = 'Banken werden geladen …'
      try { bankListe = (await rufen('banken')).banken; trefferZeichnen() }
      catch (e) { w.hidden = true; status(e.message, 'err') }
    }
  }
  function trefferZeichnen () {
    var z = el('bkTreffer'), t = el('bkSuche').value.trim().toLowerCase()
    if (!bankListe) return
    gewaehlt = null
    if (t.length < 2) { z.innerHTML = ''; return }
    var w = t.split(/\s+/)
    var l = bankListe.filter(function (b) { var n = b.name.toLowerCase(); return w.every(function (x) { return n.indexOf(x) !== -1 }) })
    z.innerHTML = l.slice(0, 12).map(function (b) {
      return '<button type="button" data-bank="' + esc(b.name) + '">' + esc(b.name) + '</button>'
    }).join('') + (l.length > 12 ? '<span>' + (l.length - 12) + ' weitere – bitte genauer suchen</span>' : l.length ? '' : '<span>Keine Bank gefunden</span>')
  }
  function bankWaehlen (name) {
    gewaehlt = bankListe.find(function (b) { return b.name === name })
    var beide = gewaehlt.arten.length > 1
    el('bkTreffer').innerHTML = '<div class="bk-gewaehlt"><b>' + esc(name) + '</b>' +
      (beide ? '<select class="bk-sel" id="bkArt" aria-label="Kontoart"><option value="personal">Privatkonto</option><option value="business">Geschäftskonto</option></select>' : '') +
      '<button type="button" class="bk-btn-primary" data-los>Weiter zur Bank</button></div>'
  }

  function kontenVerdrahten () {
    el('bkNeu').addEventListener('click', auswahlOeffnen)
    el('bkWahl').addEventListener('click', function (e) {
      var k = e.target.closest('button')
      if (!k) return
      if (k.dataset.bank) bankWaehlen(k.dataset.bank)
      if (k.dataset.los !== undefined) { k.disabled = true; freigeben(gewaehlt.name, el('bkArt') ? el('bkArt').value : gewaehlt.arten[0]).then(function () { k.disabled = false }) }
    })
    el('bkKonten').addEventListener('click', function (e) {
      var b = e.target.closest('button')
      if (!b) return
      var k = konten.find(function (x) { return x.id === b.closest('[data-konto]').dataset.konto })
      if (b.dataset.k === 'abrufen') abrufen([k.id])
      if (b.dataset.k === 'erneuern') freigeben(k.bank_name, k.kontoart)
      if (b.dataset.k === 'trennen') trennen(k)
    })
  }

  // ── Start: beim ersten Öffnen der Liquiditätsplanung ──────────
  async function zeigen () {
    if (gestartet) { zeichnen(); return }
    gestartet = true
    kontenVerdrahten(); listeVerdrahten()
    var zurueck = null
    try {
      zurueck = JSON.parse(sessionStorage.getItem('ie_bank_rueckkehr') || 'null')
      sessionStorage.removeItem('ie_bank_rueckkehr')
    } catch (e) {}
    try {
      await laden()
      frei = (await rufen('status')).freigeschaltet
    } catch (e) {
      console.error('Bankkonto:', e)
      return status('Die Bankanbindung ist noch nicht eingerichtet.')
    }
    kontenZeichnen()
    if (!frei) return konten.length ? null : status('Die Bankanbindung ist für dieses Konto nicht freigeschaltet.')
    warteschlange = warteschlange.then(abgleichen).catch(function (e) { console.error('Abgleich:', e) })

    if (zurueck && zurueck.error) return status('Die Freigabe bei der Bank wurde abgebrochen.', 'err')
    if (zurueck && zurueck.code) {
      status('Bankkonto wird verbunden …', 'busy')
      try {
        var r = await rufen('abschliessen', { code: zurueck.code, state: zurueck.state })
        await laden()
        return abrufen(r.konten, true)
      } catch (e) { return status(e.message, 'err') }
    }
    // Beim Öffnen auffrischen, höchstens alle sechs Stunden
    var alt = konten.filter(function (k) {
      return k.status === 'aktiv' && Date.parse(k.gueltig_bis || '2999-01-01') > Date.now() &&
        (!k.letzter_abruf || Date.now() - Date.parse(k.letzter_abruf) > 6 * 3600000)
    })
    if (alt.length) abrufen(alt.map(function (k) { return k.id }))
  }

  // Werte in der Tabelle „Administrativ" von Hand setzen (reiht sich ein)
  function admEintragen (monat, werte) {
    var lauf = warteschlange.then(function () {
      return planungSchreiben([ADM.id], function (a) { window.IELiqBuchungen.eintragen(a, monat, werte) })
    })
    warteschlange = lauf.catch(function () {})
    return lauf
  }

  window.IEBank = {
    zeigen: zeigen, admEintragen: admEintragen, oeffnen: oeffnen,
    // Nach Änderungen in der eingebetteten Tabelle: passt noch alles zusammen?
    pruefen: function () { if (gestartet && frei) warteschlange = warteschlange.then(abgleichen).catch(function (e) { console.error('Abgleich:', e) }) },
  }
})()
