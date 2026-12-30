import type { Transition } from 'framer-motion'

/** Crisp spring for shared-layout pills, tabs, and compact popovers (Linear/Raycast feel). */
export const SPRING_SNAPPY: Transition = {
  type: 'spring',
  stiffness: 520,
  damping: 38,
  mass: 0.7
}

/** Softer spring for modals, drawers, and floating panels. */
export const SPRING_SOFT: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 34,
  mass: 0.85
}

/** Fast ease-out curve for height/opacity disclosures and subtle fades. */
export const EASE_OUT_FAST: Transition = {
  duration: 0.18,
  ease: [0.22, 1, 0.36, 1]
}

export const EASE_OUT_MICRO: Transition = {
  duration: 0.13,
  ease: [0.22, 1, 0.36, 1]
}
