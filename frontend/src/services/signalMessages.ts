/**
 * Messages between the demo signals, for the demo map in the control room (Demo 02). Each one
 * is a pulse travelling along the demo route from one point to another, with a small label.
 * Everything here is SIMULATED: demo signals on a demo route, never real signal control.
 *
 * All of them come from what the server's demo engine reports: request, ack and passed from its
 * signal events, along the LoRa relay it is using at the time (so they skip a signal that is out
 * of the plan), and heartbeats from its simulated controllers' last-heartbeat times in each frame
 * (a controller that has gone quiet sends none).
 */
import type { DemoEvent, DemoFrame, DemoRoute, ScenarioId } from './demo'

export type MessageKind = 'heartbeat' | 'request' | 'ack' | 'passed'

/** A message from one point on the route to another, both in route metres as the server counts them. */
export type SignalMessage = { kind: MessageKind; fromM: number; toM: number; fromId: string; toId: string }

export const messageLabel: Record<MessageKind, string> = { heartbeat: 'heartbeat', request: 'request', ack: 'ack', passed: 'passed' }

/** Without ALIVE there is no ALIVE network, so no messages at all, not even heartbeats. */
export const hasSignalNetwork = (scenario: ScenarioId | null | undefined) => !!scenario && scenario !== 'without-alive'

/**
 * The messages one demo event stands for:
 *   requested  a request to that signal: over LoRa from the signal before it in the server's
 *              relay, otherwise from the ambulance (sent through the server)
 *   green      an ack back the same way
 *   passed / restored  a "passed" hand-on from that signal to the next one in the relay
 * ambulanceM is where the ambulance is along the route when the event comes in, and relay the
 * relay in the latest frame.
 */
export function messagesForEvent(e: DemoEvent, route: DemoRoute, scenario: ScenarioId, ambulanceM: number, relay: DemoFrame['relay']): SignalMessage[] {
  if (!hasSignalNetwork(scenario) || e.kind !== 'signal' || !e.signalId) return []
  const sig = route.signals.find((s) => s.id === e.signalId)
  if (!sig) return []
  const byId = (id: string | undefined) => route.signals.find((s) => s.id === id)
  const prev = byId(relay.find((h) => h.to === sig.id && h.via === 'lora')?.from)
  const next = byId(relay.find((h) => h.from === sig.id)?.to)
  const source = e.via === 'lora' && prev ? { m: prev.distanceAlongM, id: prev.id } : { m: ambulanceM, id: 'ambulance' }
  const here = { m: sig.distanceAlongM, id: sig.id }
  switch (e.state) {
    case 'requested':
      return [{ kind: 'request', fromM: source.m, toM: here.m, fromId: source.id, toId: here.id }]
    case 'green':
      return [{ kind: 'ack', fromM: here.m, toM: source.m, fromId: here.id, toId: source.id }]
    case 'passed':
    case 'restored':
      return next ? [{ kind: 'passed', fromM: here.m, toM: next.distanceAlongM, fromId: here.id, toId: next.id }] : []
    default:
      return []
  }
}

/**
 * Heartbeats sent between two frames: every controller whose last heartbeat is newer than in the
 * previous frame beats once, to a neighbour on the route (the one ahead, then the one behind, by
 * turns). Its neighbours listen for it over LoRa; one pulse per beat keeps the map readable.
 */
export function heartbeatsBetween(route: DemoRoute, prev: DemoFrame | null, frame: DemoFrame): SignalMessage[] {
  if (!hasSignalNetwork(frame.scenario) || !prev || prev.scenario !== frame.scenario || frame.storyS < prev.storyS) return []
  const out: SignalMessage[] = []
  frame.controllers.forEach((c) => {
    const before = prev.controllers.find((x) => x.id === c.id)?.lastHeartbeatS ?? null
    if (!c.up || c.lastHeartbeatS === null || (before !== null && c.lastHeartbeatS <= before)) return
    const i = route.signals.findIndex((s) => s.id === c.id)
    const ahead = Math.round(c.lastHeartbeatS) % 2 === 0
    const to = route.signals[ahead ? i + 1 : i - 1] ?? route.signals[ahead ? i - 1 : i + 1]
    if (i < 0 || !to) return
    out.push({ kind: 'heartbeat', fromM: route.signals[i].distanceAlongM, toM: to.distanceAlongM, fromId: c.id, toId: to.id })
  })
  return out
}
