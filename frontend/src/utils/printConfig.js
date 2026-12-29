/**
 * Shared physical slip & receipt dimensions (in cm).
 * Paper: 10.4cm x 14.5cm, with the 9.44cm x 11.36cm receipt box
 * centred horizontally (~0.48cm gaps) and vertically (~1.57cm gaps).
 */
export const SLIP_PRINT_CONFIG = {
  PAPER_WIDTH_CM: 10.4,
  PAPER_HEIGHT_CM: 14.5,
  RECEIPT_WIDTH_CM: 9.44,
  RECEIPT_HEIGHT_CM: 12.36,
  RECEIPT_PADDING_X_CM: 0.30,
  RECEIPT_PADDING_Y_CM: 0.25,
  // Left offset when printing on centered A6 paper with A4 printer settings (21.0cm/2 - 9.44cm/2 = 5.78cm)
  RECEIPT_PRINT_LEFT_OFFSET_CM: 5.78,
  MIN_FIT_SCALE: 0.85,
};
