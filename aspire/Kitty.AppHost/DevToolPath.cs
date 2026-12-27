using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

internal static class DevToolPath
{
    public static void Configure()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var current = Environment.GetEnvironmentVariable("PATH");
        var updated = Resolve(
            current,
            Environment.GetEnvironmentVariable("ProgramFiles"),
            Environment.GetEnvironmentVariable("USERPROFILE"),
            File.Exists);

        if (!string.Equals(current, updated, StringComparison.Ordinal))
        {
            Environment.SetEnvironmentVariable("PATH", updated);
        }
    }

    internal static string? Resolve(string? path, string? programFiles, string? userProfile, Func<string, bool> fileExists)
    {
        var entries = (path ?? string.Empty)
            .Split(';')
            .Select(e => e.Trim().Trim('"'))
            .Where(IsAbsolute)
            .Select(TrimSeparators)
            .ToList();

        var additions = new List<string>();

        void Consider(string? root, string subPath, string exe)
        {
            if (entries.Any(d => fileExists(d + "\\" + exe)))
            {
                return;
            }

            if (string.IsNullOrWhiteSpace(root) || !IsAbsolute(root.Trim()))
            {
                return;
            }

            var dir = TrimSeparators(root.Trim()) + "\\" + subPath;
            if (!fileExists(dir + "\\" + exe))
            {
                return;
            }

            if (entries.Contains(dir, StringComparer.OrdinalIgnoreCase) || additions.Contains(dir, StringComparer.OrdinalIgnoreCase))
            {
                return;
            }

            additions.Add(dir);
        }

        Consider(programFiles, @"Go\bin", "go.exe");
        Consider(userProfile, @".local\bin", "uv.exe");

        if (additions.Count == 0)
        {
            return path;
        }

        var existing = (path ?? string.Empty).TrimEnd(';');
        var suffix = string.Join(";", additions);
        return existing.Length == 0 ? suffix : existing + ";" + suffix;
    }

    private static bool IsAbsolute(string value)
    {
        if (value.Length >= 3 && char.IsAsciiLetter(value[0]) && value[1] == ':' && (value[2] == '\\' || value[2] == '/'))
        {
            return true;
        }

        return value.Length >= 3 && value[0] == '\\' && value[1] == '\\';
    }

    private static string TrimSeparators(string value)
    {
        var trimmed = value.TrimEnd('\\', '/');
        return trimmed.Length == 2 && trimmed[1] == ':' ? trimmed + "\\" : trimmed;
    }
}
