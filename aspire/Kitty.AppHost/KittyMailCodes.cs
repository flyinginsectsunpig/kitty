/// <summary>
/// Mounts infra/mail-codes' Keycloak extension (one-time codes instead of links in kitty-mobile's emails), read-only.
/// In run mode, before anything starts, <c>node infra/mail-codes/build.cjs --image &lt;this resource's image&gt;</c> reuses
/// the jar if it's up to date and otherwise rebuilds it against the jars of a temporary, never-started container of that
/// same image. Any failure (Docker, Node or JDK 17+ missing, a compile error) stops startup with the build's output and
/// leaves the last good jar in place. Publish mode builds nothing and, as before, only mounts a jar that's already there.
/// Verify locally: <c>node --test infra/mail-codes/tests/build.node-test.cjs</c>, then start the AppHost twice (the first
/// start builds the jar, the second prints that it's up to date) and once more with a broken .java file under
/// infra/mail-codes/src: startup must fail naming the compile error, with build/kitty-mail.jar unchanged.
/// </summary>
internal static class KittyMailCodesExtensions
{
    private const string Jar = "../../infra/mail-codes/build/kitty-mail.jar";
    private const string Script = "../../infra/mail-codes/build.cjs";
    private const string Target = "/opt/keycloak/providers/kitty-mail.jar";

    public static Aspire.Hosting.ApplicationModel.IResourceBuilder<T> WithKittyMailCodes<T>(this Aspire.Hosting.ApplicationModel.IResourceBuilder<T> builder)
        where T : Aspire.Hosting.ApplicationModel.ContainerResource
    {
        var jar = System.IO.Path.GetFullPath(System.IO.Path.Combine(builder.ApplicationBuilder.AppHostDirectory, Jar));
        if (!builder.ApplicationBuilder.ExecutionContext.IsRunMode)
        {
            return System.IO.File.Exists(jar) ? builder.WithBindMount(jar, Target, isReadOnly: true) : builder;
        }

        // The image is read at startup, so a WithImageTag() after this call still counts. The mount is unconditional
        // because the build either leaves a jar in place before Keycloak is created or fails startup.
        var script = System.IO.Path.GetFullPath(System.IO.Path.Combine(builder.ApplicationBuilder.AppHostDirectory, Script));
        builder.ApplicationBuilder.Eventing.Subscribe<Aspire.Hosting.ApplicationModel.BeforeStartEvent>(
            (_, cancellationToken) => BuildAsync(script, ImageOf(builder.Resource), cancellationToken));
        return builder.WithBindMount(jar, Target, isReadOnly: true);
    }

    private static string ImageOf(Aspire.Hosting.ApplicationModel.ContainerResource resource)
    {
        if (!Aspire.Hosting.ApplicationModel.ResourceExtensions.TryGetLastAnnotation<Aspire.Hosting.ApplicationModel.ContainerImageAnnotation>(resource, out var image))
        {
            throw new Aspire.Hosting.DistributedApplicationException($"kitty-mail.jar: {resource.Name} has no container image to build against.");
        }

        var name = string.IsNullOrEmpty(image.Registry) ? image.Image : $"{image.Registry}/{image.Image}";
        return string.IsNullOrEmpty(image.SHA256) ? $"{name}:{image.Tag ?? "latest"}" : $"{name}@sha256:{image.SHA256}";
    }

    private static async System.Threading.Tasks.Task BuildAsync(string script, string image, System.Threading.CancellationToken cancellationToken)
    {
        var start = new System.Diagnostics.ProcessStartInfo("node")
        {
            WorkingDirectory = System.IO.Path.GetDirectoryName(script)!,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        start.ArgumentList.Add(script);
        start.ArgumentList.Add("--image");
        start.ArgumentList.Add(image);

        var output = new System.Text.StringBuilder();
        void Collect(object sender, System.Diagnostics.DataReceivedEventArgs line)
        {
            if (line.Data is null)
            {
                return;
            }

            lock (output)
            {
                output.AppendLine(line.Data);
            }
        }

        using var node = new System.Diagnostics.Process { StartInfo = start };
        node.OutputDataReceived += Collect;
        node.ErrorDataReceived += Collect;
        try
        {
            node.Start();
        }
        catch (System.ComponentModel.Win32Exception exception)
        {
            throw new Aspire.Hosting.DistributedApplicationException($"kitty-mail.jar: couldn't run node ({exception.Message}); install Node.js or put it on PATH.", exception);
        }

        node.BeginOutputReadLine();
        node.BeginErrorReadLine();
        try
        {
            await node.WaitForExitAsync(cancellationToken);
        }
        catch (System.OperationCanceledException)
        {
            node.Kill(entireProcessTree: true);
            throw;
        }

        node.WaitForExit(); // flushes the last output lines
        if (node.ExitCode != 0)
        {
            throw new Aspire.Hosting.DistributedApplicationException(
                $"kitty-mail.jar: node {script} --image {image} failed (exit code {node.ExitCode}), so Keycloak wasn't started; the last good jar, if any, is untouched.{System.Environment.NewLine}{output}");
        }

        System.Console.Write(output.ToString());
    }
}
