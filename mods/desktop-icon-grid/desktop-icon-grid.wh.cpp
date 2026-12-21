// ==WindhawkMod==
// @id              desktop-icon-grid
// @name            Desktop Icon Grid
// @description     Pins the desktop icon spacing Explorer uses, so the grid can fill the screen with no leftover gap
// @version         1.1.0
// @author          akilluminati47
// @github          https://github.com/akilluminati47
// @include         explorer.exe
// @architecture    x86-64
// ==/WindhawkMod==

// ==WindhawkModReadme==
/*
Explorer sizes the desktop icon grid from Windows' icon spacing setting
(Personalization's old "Icon spacing", 75 by default). Windows can reset that
setting at sign-in, so a custom value in the registry doesn't stick.

This mod hands Explorer the spacing you set here instead, every time it asks.
Explorer then builds the grid itself, so saved icon positions line up.

Values use Windows' own icon spacing units, not grid pixels: Explorer turns
them into cells according to your icon size. With large icons on a 1440p
screen, vertical 78 gives 198px rows: exactly 7 rows above a 48px taskbar.

Explorer reads the spacing when it starts, so after turning the mod on or
changing a value, restart Explorer (or sign out and in).

Set a value to 0 to leave that direction to Windows.
*/
// ==/WindhawkModReadme==

// ==WindhawkModSettings==
/*
- horizontal: 0
  $name: Horizontal icon spacing
  $description: Windows' default is 75. 0 leaves it to Windows
- vertical: 78
  $name: Vertical icon spacing
  $description: Windows' default is 75. 0 leaves it to Windows
*/
// ==/WindhawkModSettings==

#include <atomic>

static std::atomic<int> g_h{0}, g_v{0};  // at 96 DPI; 0 = leave alone

static int Scaled(int value, UINT dpi) { return MulDiv(value, dpi, 96); }

static int Override(int metric, UINT dpi, int original) {
    if (metric == SM_CXICONSPACING && g_h > 0) return Scaled(g_h, dpi);
    if (metric == SM_CYICONSPACING && g_v > 0) return Scaled(g_v, dpi);
    return original;
}

// --- GetSystemMetrics / GetSystemMetricsForDpi ---------------------------

using GetSystemMetrics_t = decltype(&GetSystemMetrics);
static GetSystemMetrics_t GetSystemMetrics_Original;
static int WINAPI GetSystemMetrics_Hook(int index) {
    int r = GetSystemMetrics_Original(index);
    if (index == SM_CXICONSPACING || index == SM_CYICONSPACING) r = Override(index, GetDpiForSystem(), r);
    return r;
}

using GetSystemMetricsForDpi_t = decltype(&GetSystemMetricsForDpi);
static GetSystemMetricsForDpi_t GetSystemMetricsForDpi_Original;
static int WINAPI GetSystemMetricsForDpi_Hook(int index, UINT dpi) {
    int r = GetSystemMetricsForDpi_Original(index, dpi);
    if (index == SM_CXICONSPACING || index == SM_CYICONSPACING) r = Override(index, dpi, r);
    return r;
}

// --- SystemParametersInfoW / SystemParametersInfoForDpi ------------------

static void PatchSpi(UINT action, UINT param, PVOID pv, UINT dpi) {
    switch (action) {
        case SPI_ICONHORIZONTALSPACING:
            if (pv && g_h > 0) *(int*)pv = Scaled(g_h, dpi);
            break;
        case SPI_ICONVERTICALSPACING:
            if (pv && g_v > 0) *(int*)pv = Scaled(g_v, dpi);
            break;
        case SPI_GETICONMETRICS:
            if (pv && ((ICONMETRICSW*)pv)->cbSize >= sizeof(ICONMETRICSW)) {
                auto* m = (ICONMETRICSW*)pv;
                if (g_h > 0) m->iHorzSpacing = Scaled(g_h, dpi);
                if (g_v > 0) m->iVertSpacing = Scaled(g_v, dpi);
            }
            break;
    }
    (void)param;
}

// SPI_ICONHORIZONTALSPACING / SPI_ICONVERTICALSPACING read when pvParam is
// non-null; with a null pvParam they set the value, which is left alone.
static bool IsIconRead(UINT action, PVOID pv) {
    return pv && (action == SPI_ICONHORIZONTALSPACING || action == SPI_ICONVERTICALSPACING ||
                  action == SPI_GETICONMETRICS);
}

using SystemParametersInfoW_t = decltype(&SystemParametersInfoW);
static SystemParametersInfoW_t SystemParametersInfoW_Original;
static BOOL WINAPI SystemParametersInfoW_Hook(UINT action, UINT param, PVOID pv, UINT winIni) {
    BOOL ok = SystemParametersInfoW_Original(action, param, pv, winIni);
    if (ok && IsIconRead(action, pv)) PatchSpi(action, param, pv, GetDpiForSystem());
    return ok;
}

using SystemParametersInfoForDpi_t = decltype(&SystemParametersInfoForDpi);
static SystemParametersInfoForDpi_t SystemParametersInfoForDpi_Original;
static BOOL WINAPI SystemParametersInfoForDpi_Hook(UINT action, UINT param, PVOID pv, UINT winIni, UINT dpi) {
    BOOL ok = SystemParametersInfoForDpi_Original(action, param, pv, winIni, dpi);
    if (ok && IsIconRead(action, pv)) PatchSpi(action, param, pv, dpi);
    return ok;
}

// -------------------------------------------------------------------------

static void LoadSettings() {
    g_h = Wh_GetIntSetting(L"horizontal");
    g_v = Wh_GetIntSetting(L"vertical");
}

BOOL Wh_ModInit() {
    LoadSettings();
    Wh_SetFunctionHook((void*)GetSystemMetrics, (void*)GetSystemMetrics_Hook,
                       (void**)&GetSystemMetrics_Original);
    Wh_SetFunctionHook((void*)GetSystemMetricsForDpi, (void*)GetSystemMetricsForDpi_Hook,
                       (void**)&GetSystemMetricsForDpi_Original);
    Wh_SetFunctionHook((void*)SystemParametersInfoW, (void*)SystemParametersInfoW_Hook,
                       (void**)&SystemParametersInfoW_Original);
    Wh_SetFunctionHook((void*)SystemParametersInfoForDpi, (void*)SystemParametersInfoForDpi_Hook,
                       (void**)&SystemParametersInfoForDpi_Original);
    return TRUE;
}

void Wh_ModSettingsChanged() {
    LoadSettings();
}
