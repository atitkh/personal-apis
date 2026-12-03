import { Card, createTheme, CSSVariablesResolver, MantineColorsTuple, Paper } from '@mantine/core';

const brand: MantineColorsTuple = [
  '#eef0ff', '#dde0ff', '#b9beff', '#929aff', '#717bfe', '#5b67fe', '#505cff', '#414be4', '#3842cc', '#2c38b4',
];

// Dark surfaces: a cool, deep navy instead of Mantine's neutral grey.
const dark: MantineColorsTuple = [
  '#d5d9e6', '#aab1c5', '#828aa3', '#545c75', '#2b3247', '#222839', '#171c2a', '#0e121d', '#0a0d16', '#070910',
];

const FONT = "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif";

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: { light: 7, dark: 6 },
  colors: { brand, dark },
  fontFamily: FONT,
  headings: { fontFamily: FONT, fontWeight: '600' },
  defaultRadius: 'md',
  radius: { md: '10px', lg: '14px' },
  shadows: {
    xs: '0 1px 2px rgba(15, 23, 42, 0.06)',
    sm: '0 1px 2px rgba(15, 23, 42, 0.05), 0 4px 14px rgba(15, 23, 42, 0.06)',
    md: '0 8px 28px rgba(15, 23, 42, 0.12)',
  },
  components: {
    Card: Card.extend({ defaultProps: { radius: 'lg', shadow: 'sm', padding: 'lg', withBorder: true } }),
    Paper: Paper.extend({ defaultProps: { radius: 'lg' } }),
  },
});

export const cssVariables: CSSVariablesResolver = () => ({
  variables: {},
  light: { '--mantine-color-body': '#ffffff', '--app-bg': '#f4f5fa', '--app-surface': '#ffffff', '--app-border': '#e6e8f0' },
  dark: { '--mantine-color-body': '#131826', '--app-bg': '#0b0e17', '--app-surface': '#131826', '--app-border': '#222a3d' },
});
