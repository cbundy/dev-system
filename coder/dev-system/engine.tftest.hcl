# Plan-only tests for the factory's engine (parameter engine): present only with workspace_secrets_dir, Claude Code by
# default, and what OpenCode adds to the environment and to the wind-down scripts. A workspace on Claude Code gets
# nothing of it. Run by scripts/lint.sh (terraform test).

mock_provider "coder" {}
mock_provider "docker" {}

override_data {
  target = data.coder_workspace.me
  values = {
    start_count      = 1
    name             = "My-Work"
    id               = "ws-id"
    access_url       = "https://coder.example.com"
    template_version = "v1"
  }
}

override_data {
  target = data.coder_workspace_owner.me
  values = {
    name      = "Alice"
    id        = "owner-id"
    full_name = "Alice Example"
    email     = "alice@example.com"
  }
}

override_data {
  target = data.coder_provisioner.me
  values = {
    arch = "amd64"
    os   = "linux"
  }
}

# The agent's token and init script are only known after apply; the container
# env and entrypoint embed them.
override_resource {
  target          = coder_agent.main
  override_during = plan
  values = {
    token       = "test-token"
    init_script = "true"
  }
}

override_data {
  target = data.coder_parameter.image
  values = { value = "ghcr.io/cbundy/dev-system/base:2" }
}
override_data {
  target = data.coder_parameter.repo_url
  values = { value = "" }
}
override_data {
  target = data.coder_parameter.remote_control_mode
  values = { value = "auto" }
}
override_data {
  target = data.coder_parameter.remote_control_skip_permissions
  values = { value = "false" }
}
override_data {
  target = data.coder_parameter.remote_control_resume
  values = { value = "false" }
}
override_data {
  target = data.coder_parameter.cpus
  values = { value = "2" }
}
override_data {
  target = data.coder_parameter.memory_gb
  values = { value = "8" }
}
override_data {
  target = data.coder_parameter.template_testing
  values = { value = "false" }
}
override_data {
  target = data.coder_parameter.coder_login
  values = { value = "false" }
}
override_data {
  target = data.coder_parameter.ring
  values = { value = "consumer" }
}
override_data {
  target = data.coder_parameter.gh_login
  values = { value = "private" }
}
override_data {
  target = data.coder_parameter.extra_trusted_authors
  values = { value = "" }
}
override_data {
  target = data.coder_parameter.git_email
  values = { value = "" }
}

override_data {
  target = data.coder_parameter.claude_budget_usd
  values = { value = "250" }
}
override_data {
  target = data.coder_parameter.claude_budget_reset_day
  values = { value = "15" }
}

override_data {
  target = data.coder_parameter.claude_login
  values = { value = "private" }
}

variables {
  claude_auth_volume_name = ""
  workspace_secrets_dir   = "/srv/ws-secrets"
  wind_down_minutes       = 10
}

run "no_secrets_dir_no_parameter" {
  command = plan

  variables {
    workspace_secrets_dir = ""
  }

  assert {
    condition     = length(data.coder_parameter.engine) == 0
    error_message = "the engine parameter needs workspace_secrets_dir, where the key's file is"
  }
  assert {
    condition     = length([for e in docker_container.workspace[0].env : e if startswith(e, "FABRIEK_ENGINE") || startswith(e, "FABRIEK_BUDGET_")]) == 0
    error_message = "without the parameter the container must get nothing about an engine"
  }
}

run "claude_code_is_the_default_and_gets_nothing_new" {
  command = plan

  override_data {
    target = data.coder_parameter.engine
    values = { value = "claude-code" }
  }

  assert {
    condition     = data.coder_parameter.engine[0].default == "claude-code" && [for o in data.coder_parameter.engine[0].option : o.value] == ["claude-code", "opencode"]
    error_message = "the engine is claude-code by default, or opencode"
  }
  assert {
    condition     = length([for e in docker_container.workspace[0].env : e if startswith(e, "FABRIEK_ENGINE") || startswith(e, "FABRIEK_BUDGET_")]) == 0
    error_message = "on Claude Code the container must get nothing about an engine"
  }
  assert {
    condition     = !strcontains(coder_agent.main.startup_script, "/persist/opencode") && coder_script.wind_down[0].script == "WIND_DOWN_CAP_MS=600000\n${file("wind-down.sh")}"
    error_message = "on Claude Code the scripts must be as they were"
  }
}

run "opencode" {
  command = plan

  override_data {
    target = data.coder_parameter.engine
    values = { value = "opencode" }
  }

  assert {
    condition     = contains(docker_container.workspace[0].env, "FABRIEK_ENGINE=opencode") && contains(docker_container.workspace[0].env, "FABRIEK_BUDGET_USD=250") && contains(docker_container.workspace[0].env, "FABRIEK_BUDGET_RESET_DAY=15")
    error_message = "OpenCode must get the engine and the budget"
  }
  assert {
    condition     = length([for v in docker_container.workspace[0].volumes : v if v.container_path == "/run/secrets/dev-system-workspace" && v.read_only]) == 1
    error_message = "the workspace's own folder, with the key's file, must be mounted read-only"
  }
  assert {
    condition     = strcontains(coder_agent.main.startup_script, "timeout -k 10 300 dev-init") && strcontains(coder_agent.main.startup_script, "dev-remote-control --post-start")
    error_message = "the start-up script must run the image's own start commands"
  }
  assert {
    condition     = strcontains(coder_agent.main.startup_script, "( export CLAUDE_CONFIG_DIR=/persist/opencode/config\n") && startswith(coder_script.wind_down[0].script, "WIND_DOWN_CAP_MS=600000\nexport CLAUDE_CONFIG_DIR=/persist/opencode/config\n")
    error_message = "the wind-down must look for the loop in OpenCode's settings folder"
  }
}
