#include <stdint.h>
#include <string.h>
#include <ctype.h>
#include <math.h>

int normalize_title_c(const char *src, char *dest, int max_len) {
    if (!src || !dest || max_len <= 0) return 0;
    
    int w = 0;
    int in_paren = 0;
    int in_bracket = 0;
    int in_brace = 0;

    for (int i = 0; src[i] != '\0' && w < max_len - 1; i++) {
        char c = src[i];
        if (c == '(') { in_paren++; continue; }
        if (c == ')') { if (in_paren > 0) in_paren--; continue; }
        if (c == '[') { in_bracket++; continue; }
        if (c == ']') { if (in_bracket > 0) in_bracket--; continue; }
        if (c == '{') { in_brace++; continue; }
        if (c == '}') { if (in_brace > 0) in_brace--; continue; }

        if (in_paren > 0 || in_bracket > 0 || in_brace > 0) {
            continue;
        }

        if (isalnum((unsigned char)c)) {
            dest[w++] = (char)tolower((unsigned char)c);
        }
    }
    dest[w] = '\0';
    return w;
}

int calculate_similarity_c(const char *s1, const char *s2) {
    if (!s1 || !s2) return 0;
    if (strcmp(s1, s2) == 0) return 1000;

    int len1 = (int)strlen(s1);
    int len2 = (int)strlen(s2);
    if (len1 == 0 || len2 == 0) return 0;

    if (len1 >= 4 && len2 >= 4) {
        if (strstr(s1, s2) || strstr(s2, s1)) return 950;
    }

    int max_len = len1 > len2 ? len1 : len2;
    if (max_len > 255) max_len = 255;
    
    int v0[256];
    int v1[256];

    for (int i = 0; i <= len2 && i < 256; i++) {
        v0[i] = i;
    }

    for (int i = 0; i < len1 && i < 255; i++) {
        v1[0] = i + 1;
        for (int j = 0; j < len2 && j < 255; j++) {
            int cost = (s1[i] == s2[j]) ? 0 : 1;
            int del = v0[j + 1] + 1;
            int ins = v1[j] + 1;
            int sub = v0[j] + cost;
            int min = del < ins ? del : ins;
            v1[j + 1] = min < sub ? min : sub;
        }
        for (int j = 0; j <= len2 && j < 256; j++) {
            v0[j] = v1[j];
        }
    }

    int dist = v0[len2 > 255 ? 255 : len2];
    int sim = (int)(((max_len - dist) * 1000) / max_len);
    return sim < 0 ? 0 : sim;
}

int logarithmic_volume_c(int linear_volume) {
    if (linear_volume <= 0) return 0;
    if (linear_volume >= 100) return 100;
    
    double normalized = (double)linear_volume / 100.0;
    double log_val = (pow(10.0, normalized) - 1.0) / 9.0;
    int result = (int)round(log_val * 100.0);
    return result > 100 ? 100 : (result < 0 ? 0 : result);
}
