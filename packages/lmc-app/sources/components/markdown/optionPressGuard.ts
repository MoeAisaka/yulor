/**
 * Synchronous single-flight + settled-selection guard for clickable `<options>` / `<followups>`
 * buttons so rapid double/triple clicks or slow send round-trips never emit duplicate messages,
 * while genuine send rejections (both synchronous and delayed async server refusals) or thrown
 * errors unlock cleanly for retry.
 */
export interface OptionPressLockState {
    selectedIndex: number | null;
    inFlight: boolean;
}

export interface OptionPressTriggerControls {
    /** Unlocks this attempt if an async delivery callback rejects after enqueueing settled. */
    unlock: () => void;
}

export interface OptionPressLockController {
    getState: () => OptionPressLockState;
    tryTrigger: (
        index: number,
        handler: (controls: OptionPressTriggerControls) => boolean | void | Promise<boolean | void>,
    ) => Promise<boolean>;
    reset: () => void;
}

export function createOptionPressLock(
    onChange?: (state: OptionPressLockState) => void,
): OptionPressLockController {
    let state: OptionPressLockState = { selectedIndex: null, inFlight: false };
    let epoch = 0;

    const emit = (next: OptionPressLockState) => {
        state = next;
        onChange?.({ ...state });
    };

    return {
        getState: () => ({ ...state }),
        reset: () => {
            epoch += 1;
            emit({ selectedIndex: null, inFlight: false });
        },
        tryTrigger: async (index, handler) => {
            if (state.inFlight || state.selectedIndex !== null) {
                return false;
            }
            epoch += 1;
            const currentEpoch = epoch;
            let unlocked = false;
            const unlock = () => {
                if (epoch !== currentEpoch) return;
                unlocked = true;
                epoch += 1;
                emit({ selectedIndex: null, inFlight: false });
            };
            emit({ selectedIndex: index, inFlight: true });
            try {
                const outcome = await handler({ unlock });
                if (unlocked || epoch !== currentEpoch) return false;
                if (outcome === false) {
                    epoch += 1;
                    emit({ selectedIndex: null, inFlight: false });
                    return false;
                }
                emit({ selectedIndex: index, inFlight: false });
                return true;
            } catch {
                if (!unlocked && epoch === currentEpoch) {
                    epoch += 1;
                    emit({ selectedIndex: null, inFlight: false });
                }
                return false;
            }
        },
    };
}
