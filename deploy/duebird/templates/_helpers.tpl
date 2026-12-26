{{/* Refuse to deploy by anything but a digest. This is the T-CICD-13 control:
     no mutable tag ever decides what production runs. */}}
{{- define "duebird.image" -}}
{{- $repo := .Values.image.repository -}}
{{- $digest := .Values.image.digest -}}
{{- if not $repo -}}
{{- fail "image.repository is required" -}}
{{- end -}}
{{- if not $digest -}}
{{- fail "image.digest is required: deploy by digest, never a tag (T-CICD-13). Set image.digest=sha256:..." -}}
{{- end -}}
{{- if not (hasPrefix "sha256:" $digest) -}}
{{- fail "image.digest must be a sha256:... digest, not a tag (T-CICD-13)" -}}
{{- end -}}
{{- printf "%s@%s" $repo $digest -}}
{{- end -}}

{{- define "duebird.env" -}}
{{- $e := .Values.environment -}}
{{- if not (or (eq $e "staging") (eq $e "prod")) -}}
{{- fail "environment must be 'staging' or 'prod'" -}}
{{- end -}}
{{- $e -}}
{{- end -}}
