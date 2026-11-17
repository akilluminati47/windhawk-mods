// ==WindhawkMod==
// @id              center-all-windows
// @name            Center Window Menu Item
// @description     Adds "Center" to the title-bar right-click menu
// @version         1.3
// @author          akilluminati47
// @github          https://github.com/akilluminati47
// @include         *
// ==/WindhawkMod==

// ==WindhawkModReadme==
/*
Right-click a title bar → **Center**.
*/
// ==/WindhawkModReadme==

#define ID 0xCE0
using P = LRESULT(WINAPI*)(HWND, UINT, WPARAM, LPARAM);
P W, A;

LRESULT Go(P o, HWND h, UINT m, WPARAM w, LPARAM l) {
    if ((m == WM_SYSCOMMAND || m == WM_NCRBUTTONUP || m == WM_CONTEXTMENU || m == 0x313) &&
        (GetWindowLongW(h, GWL_STYLE) & (WS_CAPTION | WS_CHILD)) == WS_CAPTION) {
        if (m == WM_SYSCOMMAND && (w & 0xFFF0) == ID) {
            MONITORINFO i{sizeof i}; RECT r, &k = i.rcWork;
            GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &i); GetWindowRect(h, &r);
            SetWindowPos(h, 0, (k.left + k.right - r.right + r.left) / 2, (k.top + k.bottom - r.bottom + r.top) / 2, 0, 0, SWP_NOSIZE | SWP_NOZORDER);
            return 0;
        }
        HMENU s = GetSystemMenu(h, 0);
        if (GetMenuState(s, ID, 0) == (UINT)-1) InsertMenuW(s, SC_CLOSE, 0, ID, L"Center");
    }
    return o(h, m, w, l);
}
LRESULT WINAPI HW(HWND h, UINT m, WPARAM w, LPARAM l) { return Go(W, h, m, w, l); }
LRESULT WINAPI HA(HWND h, UINT m, WPARAM w, LPARAM l) { return Go(A, h, m, w, l); }

BOOL Wh_ModInit() {
    return Wh_SetFunctionHook((void*)DefWindowProcW, (void*)HW, (void**)&W) &&
           Wh_SetFunctionHook((void*)DefWindowProcA, (void*)HA, (void**)&A);
}
