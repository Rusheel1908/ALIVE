/**
 * Link between the driver app and the ALIVE back end (Socket.IO).
 *
 * Proposed message contract, to be agreed with the back end (Step 0):
 *
 *   app → server   "alive:event"   AliveEvent, acknowledged with { ok: true }
 *       types: duty_changed, trip_started, gps, hospital_changed, signals_released,
 *              signal_passed_gps, hospital_arrival, trip_completed, trip_cancelled
 *       Every event has a unique eventId so the server can ignore duplicates after a reconnect.
 *
 *   server → app   "signal:status" SignalStatusMessage
 *       The only source of signal states. The app never marks a signal green by itself.
 *
 * While the server is unreachable, events are kept on the phone and sent in order on reconnect.
 * GPS events are not queued (only the newest position matters).
 */
import { io, type Socket } from 'socket.io-client'
import { config } from '../config'
import { uid } from '../lib/crypto'
import { load, save } from '../lib/storage'
import { createStore, useStore } from '../lib/store'
import type { SignalState } from '../types'

export type AliveEventType =
  | 'duty_changed'
  | 'trip_started'
  | 'gps'
  | 'hospital_changed'
  | 'signals_released'
  | 'signal_passed_gps'
  | 'hospital_arrival'
  | 'trip_completed'
  | 'trip_cancelled'

export type AliveEvent = {
  eventId: string
  type: AliveEventType
  driverId: string
  tripId: string | null
  at: number
  payload: Record<string, unknown>
}

export type SignalStatusMessage = {
  tripId: string
  signalId: string
  state: SignalState
  /** true only when confirmed by the signal controller or camera verification. */
  verified: boolean
  source?: string
  at: number
}

type ConnState = { connection: 'disconnected' | 'connecting' | 'connected'; pending: number; everConnected: boolean }

export const coordinationStore = createStore<ConnState>({ connection: 'disconnected', pending: 0, everConnected: false })
export const useCoordination = () => useStore(coordinationStore)

let socket: Socket | null = null
let driverId: string | null = null
let queue: AliveEvent[] = []
let flushing = false
const statusListeners = new Set<(m: SignalStatusMessage) => void>()
const ackListeners = new Set<(eventId: string) => void>()

const queueKey = () => `queue.${driverId}`
function setQueue(next: AliveEvent[]) {
  queue = next
  save(queueKey(), queue)
  coordinationStore.set((s) => ({ ...s, pending: queue.length }))
}

export function onSignalStatus(l: (m: SignalStatusMessage) => void): () => void {
  statusListeners.add(l)
  return () => statusListeners.delete(l)
}

/** Called when the server acknowledges an event (it is then "server-confirmed"). */
export function onAck(l: (eventId: string) => void): () => void {
  ackListeners.add(l)
  return () => ackListeners.delete(l)
}

export function connect(id: string, token: string): void {
  if (socket && driverId === id) return
  disconnect()
  driverId = id
  queue = load<AliveEvent[]>(queueKey(), [])
  coordinationStore.set((s) => ({ ...s, connection: 'connecting', pending: queue.length }))
  socket = io(config.backendUrl, { auth: { token, driverId: id }, transports: ['websocket', 'polling'], reconnectionDelayMax: 5_000 })
  socket.on('connect', () => {
    coordinationStore.set((s) => ({ ...s, connection: 'connected', everConnected: true }))
    void flush()
  })
  socket.on('disconnect', () => coordinationStore.set((s) => ({ ...s, connection: 'connecting' })))
  socket.on('connect_error', () => coordinationStore.set((s) => ({ ...s, connection: 'connecting' })))
  socket.on('signal:status', (m: SignalStatusMessage) => statusListeners.forEach((l) => l(m)))
}

export function disconnect(): void {
  socket?.removeAllListeners()
  socket?.disconnect()
  socket = null
  coordinationStore.set((s) => ({ ...s, connection: 'disconnected' }))
}

function emitWithAck(evt: AliveEvent): Promise<boolean> {
  return new Promise((resolve) => {
    if (!socket?.connected) return resolve(false)
    socket.timeout(5_000).emit('alive:event', evt, (err: unknown, res?: { ok?: boolean }) => resolve(!err && res?.ok !== false))
  })
}

async function flush() {
  if (flushing) return
  flushing = true
  try {
    while (queue.length && socket?.connected) {
      const evt = queue[0]
      if (!(await emitWithAck(evt))) break
      setQueue(queue.slice(1))
      ackListeners.forEach((l) => l(evt.eventId))
    }
  } finally {
    flushing = false
  }
}

/** Sends an event. Returns its id; acknowledgement arrives later through onAck. */
export function send(type: AliveEventType, tripId: string | null, payload: Record<string, unknown>, eventId = uid()): string {
  if (!driverId) return eventId
  const evt: AliveEvent = { eventId, type, driverId, tripId, at: Date.now(), payload }
  if (type === 'gps') {
    if (socket?.connected) socket.emit('alive:event', evt)
    return eventId
  }
  setQueue([...queue, evt])
  void flush()
  return eventId
}
