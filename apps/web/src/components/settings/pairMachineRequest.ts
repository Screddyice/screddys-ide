import { create } from "zustand";

/** A request, made outside Settings, to open the pairing dialog on the Connections page. */
export const usePairMachineRequest = create<{ requested: boolean }>(() => ({ requested: false }));

export function requestPairMachine() {
  usePairMachineRequest.setState({ requested: true });
}

export function clearPairMachineRequest() {
  usePairMachineRequest.setState({ requested: false });
}
