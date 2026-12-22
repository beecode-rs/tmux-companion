import { useSyncExternalStore } from 'react'

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

const reducedMotionStore = {
  getIsReducedMotionPreferred: (): boolean => {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches
  },

  subscribe: (listener: () => void): (() => void) => {
    const mediaQueryList = window.matchMedia(REDUCED_MOTION_QUERY)

    mediaQueryList.addEventListener('change', listener)

    return () => {
      mediaQueryList.removeEventListener('change', listener)
    }
  },
}

export const useIsReducedMotionPreferred = (): boolean => {
  return useSyncExternalStore(reducedMotionStore.subscribe, reducedMotionStore.getIsReducedMotionPreferred)
}
