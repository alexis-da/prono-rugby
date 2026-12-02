// =====================================================================
//  Edge Function Supabase : sync-results
//  Récupère le score, les essais et les cartons jaunes des matchs, EN DIRECT
//  pendant le match puis au coup de sifflet final.
//  Source principale : API du site officiel sixnationsrugby.com ; secours : ESPN.
//
//  - Programmée toutes les minutes (Supabase > Integrations > Cron).
//  - Pendant un match : status = 'live' (points provisoires) + chrono.
//  - À la fin : status = 'final'. Les matchs terminés depuis moins de 3 jours
//    sont revérifiés toutes les 30 min (corrections tardives d'ESPN).
//  - Ne touche jamais un résultat saisi à la main par l'admin (result_source = 'manual').
//  - Fichier autonome, sans dépendance : il peut être collé tel quel dans
//    l'éditeur d'Edge Functions du tableau de bord Supabase.
// =====================================================================

// Source principale : API officielle du site sixnationsrugby.com (compétition 1055 = Tournoi masculin,
// saison = année × 100, ex. 202700). Source de secours : API publique d'ESPN.
const SIX_NATIONS_API = 'https://sdp.sixnationsrugby.com/api'
const SIX_NATIONS_COMP = 1055
const OFFICIAL_TEAMS: Record<string, string> = { fra: 'FRA', eng: 'ENG', ire: 'IRL', sco: 'SCO', wal: 'WAL', ita: 'ITA' }
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/rugby/180659' // 180659 = Six Nations
const ESPN_TEAMS: Record<string, string> = { FRA: 'FRA', ENG: 'ENG', IRE: 'IRL', IRL: 'IRL', SCO: 'SCO', WAL: 'WAL', ITA: 'ITA' }
const LOOKBACK_DAYS = 3
const RECHECK_FINAL_MIN = 30 // revérifie un match terminé (auto) au plus toutes les 30 min
const MIN_INTERVAL_MS = 20_000 // anti-spam : au plus une synchro toutes les 20 s

type Fetch = typeof fetch

interface DbMatch {
  id: number
  kickoff: string
  home: string
  away: string
  status: 'scheduled' | 'live' | 'final'
  result_source: 'auto' | 'manual' | null
  result_updated_at: string | null
  home_tries: number | null
  away_tries: number | null
}

/** Ce qu'une source dit d'un match. */
interface Reading {
  source: 'site officiel' | 'ESPN'
  ref: string
  state: 'pending' | 'live' | 'final'
  detail?: string
  home?: number
  away?: number
  homeTries?: number | null
  awayTries?: number | null
  homeYellows?: number | null
  awayYellows?: number | null
  clock?: string | null
}

export interface SyncOptions {
  supabaseUrl: string
  serviceKey: string
  now?: Date
  force?: boolean
  fetchFn?: Fetch
}

export interface SyncResult {
  skipped?: boolean
  checked: number
  updated: number
  messages: string[]
}

function restClient(url: string, key: string, fetchFn: Fetch) {
  const headers: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' }
  // Clé "service_role" historique (JWT) : à passer aussi en Authorization.
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`
  return {
    async get<T>(path: string): Promise<T> {
      const r = await fetchFn(`${url}/rest/v1/${path}`, { headers })
      if (!r.ok) throw new Error(`GET ${path} : ${r.status} ${await r.text()}`)
      return r.json()
    },
    async patch(path: string, body: unknown) {
      const r = await fetchFn(`${url}/rest/v1/${path}`, {
        method: 'PATCH',
        headers: { ...headers, Prefer: 'return=minimal' },
        body: JSON.stringify(body),
      })
      if (!r.ok) throw new Error(`PATCH ${path} : ${r.status} ${await r.text()}`)
    },
  }
}

const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '')

// deno-lint-ignore no-explicit-any
type Json = any

/**
 * Texte du chrono affiché dans l'appli.
 * Observé en direct (Top 14, 28/11/2026) : ESPN laisse parfois le chrono bloqué
 * à "1'" (clock = 0) pendant tout le match. On n'affiche donc la minute que si
 * le chrono avance vraiment, sinon la période.
 */
export function clockLabel(status: Json): string {
  const name: string = status?.type?.name ?? ''
  if (name.includes('HALFTIME')) return 'Mi-temps'
  if (Number(status?.clock) > 0 && status?.displayClock) return status.displayClock
  if (name.includes('FIRST_HALF') || status?.period === 1) return '1re mi-temps'
  if (name.includes('SECOND_HALF') || status?.period === 2) return '2e mi-temps'
  if (name.includes('EXTRA') || name.includes('OVERTIME')) return 'Prolongations'
  return 'En cours'
}

/** Chrono affiché pour un match en cours, d'après l'API officielle. */
export function officialClock(match: Json): string {
  const period = String(match?.period?.name ?? match?.period ?? '').toLowerCase()
  if (period === 'half time') return 'Mi-temps'
  if (Number(match?.minute) > 0) return `${match.minute}'`
  if (period === 'first half') return '1re mi-temps'
  if (period === 'second half') return '2e mi-temps'
  return 'En cours'
}

export async function syncResults(opts: SyncOptions): Promise<SyncResult> {
  const fetchFn = opts.fetchFn ?? fetch
  const now = opts.now ?? new Date()
  const db = restClient(opts.supabaseUrl, opts.serviceKey, fetchFn)
  const messages: string[] = []

  const [status] = await db.get<{ last_run_at: string | null }[]>('sync_status?select=last_run_at&id=eq.1')
  if (!opts.force && status?.last_run_at && Date.now() - new Date(status.last_run_at).getTime() < MIN_INTERVAL_MS) {
    return { skipped: true, checked: 0, updated: 0, messages: ['Synchro déjà lancée il y a quelques secondes'] }
  }

  const from = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000).toISOString()
  const matches = await db.get<DbMatch[]>(
    `matches?select=id,kickoff,home,away,status,result_source,result_updated_at,home_tries,away_tries` +
      `&kickoff=gte.${encodeURIComponent(from)}&kickoff=lte.${encodeURIComponent(now.toISOString())}&order=kickoff.asc`,
  )
  const recheckBefore = now.getTime() - RECHECK_FINAL_MIN * 60_000
  const todo = matches.filter(
    (m) =>
      m.result_source !== 'manual' &&
      (m.status !== 'final' ||
        m.result_source === null ||
        // Essais/cartons parfois publiés en retard : on revérifie à chaque passage tant qu'ils manquent
        m.home_tries === null ||
        m.away_tries === null ||
        !m.result_updated_at ||
        new Date(m.result_updated_at).getTime() < recheckBefore),
  )

  // ------------------------------------------------------------------
  //  Source 1 : API officielle du Tournoi (sixnationsrugby.com)
  // ------------------------------------------------------------------
  const official = async (path: string): Promise<Json> => {
    const r = await fetchFn(`${SIX_NATIONS_API}/${path}`)
    if (!r.ok) throw new Error(`${path} : ${r.status}`)
    return r.json()
  }
  const seasons = new Map<number, Json[]>()
  const officialSeason = async (year: number) => {
    if (!seasons.has(year)) {
      seasons.set(year, (await official(`v1/competitions/${SIX_NATIONS_COMP}/seasons/${year}00/matches?_limit=50`)).data ?? [])
    }
    return seasons.get(year)!
  }
  async function fromOfficial(m: DbMatch): Promise<Reading | null> {
    const k = new Date(m.kickoff)
    const match = (await officialSeason(k.getUTCFullYear())).find((x: Json) => {
      const teams = [OFFICIAL_TEAMS[x.homeTeam?.abbreviatedName], OFFICIAL_TEAMS[x.awayTeam?.abbreviatedName]]
      return teams.includes(m.home) && teams.includes(m.away) &&
        Math.abs(new Date(x.kickoff).getTime() - k.getTime()) < 2 * 86_400_000
    })
    if (!match) return null
    const ref = `6N:${match.matchId}`
    if (match.matchStatus !== 'result' && match.matchStatus !== 'in-play') {
      return { source: 'site officiel', ref, state: 'pending', detail: match.matchStatus === 'fixture' ? 'pas encore commencé' : `statut « ${match.matchStatus} »` }
    }
    const live = match.matchStatus === 'in-play'
    const score: Record<string, number> = {}
    for (const t of [match.homeTeam, match.awayTeam]) {
      score[OFFICIAL_TEAMS[t.abbreviatedName]] = Number(live ? t.score?.current : (t.score?.final ?? t.score?.current))
    }
    const tries: Record<string, number | null> = {}
    const yellows: Record<string, number | null> = {}
    try {
      for (const t of await official(`v1/matches/${match.matchId}/stats/teams`)) {
        const code = OFFICIAL_TEAMS[t.team?.abbreviation]
        const ts = t.teamStats ?? {}
        const has = Object.keys(ts).length > 0 // clé absente = 0 quand les stats existent
        tries[code] = has ? Number(ts.scoring?.tryScored ?? 0) : null
        yellows[code] = has ? Number(ts.discipline?.yellowCard ?? 0) : null
      }
    } catch {
      // on garde au moins le score
    }
    return {
      source: 'site officiel', ref, state: live ? 'live' : 'final',
      home: score[m.home], away: score[m.away],
      homeTries: tries[m.home] ?? null, awayTries: tries[m.away] ?? null,
      homeYellows: yellows[m.home] ?? null, awayYellows: yellows[m.away] ?? null,
      clock: live ? officialClock(match) : null,
    }
  }

  // ------------------------------------------------------------------
  //  Source 2 (secours) : API publique d'ESPN
  // ------------------------------------------------------------------
  const espn = async (path: string): Promise<Json> => {
    const r = await fetchFn(`${ESPN}/${path}`)
    if (!r.ok) throw new Error(`ESPN ${path} : ${r.status}`)
    return r.json()
  }
  const boards = new Map<string, Json[]>()
  const eventsOn = async (day: string) => {
    if (!boards.has(day)) boards.set(day, (await espn(`scoreboard?dates=${day}`)).events ?? [])
    return boards.get(day)!
  }
  async function fromEspn(m: DbMatch): Promise<Reading | null> {
    const k = new Date(m.kickoff)
    const days = [ymd(k), ymd(new Date(k.getTime() - 86_400_000)), ymd(new Date(k.getTime() + 86_400_000))]
    let event: Json = null
    for (const day of days) {
      event = (await eventsOn(day)).find((e: Json) => {
        const codes = e.competitions[0].competitors.map((c: Json) => ESPN_TEAMS[c.team.abbreviation])
        return codes.includes(m.home) && codes.includes(m.away)
      })
      if (event) break
    }
    if (!event) return null
    const ref = `ESPN:${event.id}`
    const type = event.status?.type ?? {}
    const finished = type.completed === true
    const live = type.state === 'in'
    if (!finished && !live) {
      return { source: 'ESPN', ref, state: 'pending', detail: type.state === 'post' ? `pas de résultat (${type.description ?? type.name})` : 'pas encore commencé' }
    }
    const score: Record<string, number> = {}
    for (const c of event.competitions[0].competitors) score[ESPN_TEAMS[c.team.abbreviation]] = Number(c.score)
    // Stats détaillées (essais, cartons) : souvent absentes pendant le match.
    const stats: Record<string, Record<string, string>> = {}
    try {
      const summary = await espn(`summary?event=${event.id}`)
      for (const t of summary.boxscore?.teams ?? []) {
        stats[ESPN_TEAMS[t.team.abbreviation]] = Object.fromEntries(
          (t.statistics?.[0]?.stats ?? []).map((s: Json) => [s.name, s.displayValue]),
        )
      }
    } catch {
      // on garde au moins le score
    }
    const stat = (team: string, name: string) => {
      const v = Number(stats[team]?.[name])
      return stats[team]?.[name] != null && Number.isInteger(v) && v >= 0 ? v : null
    }
    return {
      source: 'ESPN', ref, state: finished ? 'final' : 'live',
      home: score[m.home], away: score[m.away],
      homeTries: stat(m.home, 'tries'), awayTries: stat(m.away, 'tries'),
      homeYellows: stat(m.home, 'yellowCards'), awayYellows: stat(m.away, 'yellowCards'),
      clock: live ? clockLabel(event.status) : null,
    }
  }

  let updated = 0
  for (const m of todo) {
    const label = `${m.home}–${m.away}`
    const errors: string[] = []
    let r: Reading | null = null
    try {
      r = await fromOfficial(m)
    } catch (e) {
      errors.push(`site officiel : ${(e as Error).message}`)
    }
    // Secours ESPN : si le site officiel ne répond pas / ne connaît pas le match,
    // ou s'il manque les essais/cartons d'un match terminé.
    const missingStats = (x: Reading | null) =>
      x?.state === 'final' && (x.homeTries == null || x.awayTries == null || x.homeYellows == null || x.awayYellows == null)
    if (!r || missingStats(r)) {
      try {
        const e = await fromEspn(m)
        if (!r) r = e
        else if (e?.state === 'final') {
          r = {
            ...r,
            homeTries: r.homeTries ?? e.homeTries, awayTries: r.awayTries ?? e.awayTries,
            homeYellows: r.homeYellows ?? e.homeYellows, awayYellows: r.awayYellows ?? e.awayYellows,
          }
        }
      } catch (e) {
        errors.push(`ESPN : ${(e as Error).message}`)
      }
    }

    if (!r) { messages.push(`${label} : introuvable${errors.length ? ` (${errors.join(' ; ')})` : ''}`); continue }
    if (r.state === 'pending') { messages.push(`${label} : ${r.detail}`); continue }
    if (!Number.isInteger(r.home) || !Number.isInteger(r.away)) { messages.push(`${label} : score illisible`); continue }

    // Garde-fou : 5 points par essai minimum
    const homeTries = r.homeTries != null && r.homeTries * 5 <= r.home! ? r.homeTries : null
    const awayTries = r.awayTries != null && r.awayTries * 5 <= r.away! ? r.awayTries : null
    const live = r.state === 'live'
    try {
      // Le filtre or=() protège une saisie manuelle faite pendant la synchro.
      await db.patch(`matches?id=eq.${m.id}&or=(result_source.is.null,result_source.eq.auto)`, {
        home_score: r.home,
        away_score: r.away,
        home_tries: homeTries,
        away_tries: awayTries,
        home_yellows: r.homeYellows ?? null,
        away_yellows: r.awayYellows ?? null,
        status: live ? 'live' : 'final',
        live_clock: live ? r.clock ?? 'En cours' : null,
        result_source: 'auto',
        result_updated_at: now.toISOString(),
        espn_event_id: r.ref, // référence du match chez la source ("6N:…" ou "ESPN:…")
      })
      updated++
      messages.push(
        `${label}${live ? ` (en direct, ${r.clock})` : ''} : ${r.home}–${r.away}` +
          ` (essais ${homeTries ?? '?'}–${awayTries ?? '?'}, cartons ${r.homeYellows ?? '?'}–${r.awayYellows ?? '?'}) [${r.source}]`,
      )
    } catch (e) {
      messages.push(`${label} : erreur ${(e as Error).message}`)
    }
  }

  if (todo.length === 0) messages.push('Aucun match à synchroniser')
  await db.patch('sync_status?id=eq.1', {
    last_run_at: new Date().toISOString(),
    last_updated: updated,
    last_message: messages.join(' · ').slice(0, 1000),
  })
  return { checked: todo.length, updated, messages }
}

// ---------------------------------------------------------------------
//  Point d'entrée HTTP (exécuté uniquement dans l'environnement Supabase/Deno)
// ---------------------------------------------------------------------
// deno-lint-ignore no-explicit-any
declare const Deno: any

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

if (typeof Deno !== 'undefined') {
  Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
    try {
      const result = await syncResults({
        supabaseUrl: Deno.env.get('SUPABASE_URL'),
        serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SUPABASE_SECRET_KEY'),
      })
      return new Response(JSON.stringify(result), { headers: { ...cors, 'Content-Type': 'application/json' } })
    } catch (e) {
      return new Response(JSON.stringify({ error: (e as Error).message }), {
        status: 500,
        headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }
  })
}
